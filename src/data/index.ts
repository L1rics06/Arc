import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { isId } from "../contracts";
import type {
  Access,
  Change,
  Create,
  DataScope,
  Mutation,
  Resolution,
  Revision,
  Schedule,
  ScheduleInput,
  Update,
} from "./contracts";
import { initialize } from "./schema";

const fields = "id, revision, title, startsAt, remindBeforeMinutes, remindAt, status, delivery";
const history = "id, revision, operationId, kind, recordedAt, startsAt, remindAt, claimId, outcome";

/** 只接受有效的绝对时间。SQLite 和 JS 必须能无损往返同一个毫秒值。 */
function validTime(value: number) {
  return Number.isSafeInteger(value) && Number.isFinite(new Date(value).getTime());
}

/** 提醒提前量为 null 时只保存日程，不创建待投递提醒。 */
function reminder(input: ScheduleInput) {
  const { title, startsAt, remindBeforeMinutes: minutes } = input;
  if (
    typeof title !== "string" ||
    !title.trim() ||
    title.length > 256 ||
    title.includes("\0") ||
    !validTime(startsAt)
  ) {
    throw Error("invalid schedule");
  }

  if (minutes === null) {
    return null;
  }

  const at = startsAt - minutes * 60_000;
  if (!Number.isSafeInteger(minutes) || minutes < 0 || !validTime(at)) {
    throw Error("invalid reminder");
  }

  return at;
}

/** 宿主持有数据库和绑定能力。调用方只获得所属用户、项目内的受限业务接口。 */
export function openDataCore(filename: string, clock: () => number = Date.now) {
  const db = new Database(filename, { create: true, strict: true });
  let closed = false;

  try {
    initialize(db);
  } catch (error) {
    db.close();
    throw error;
  }

  function close() {
    if (!closed) {
      closed = true;
      db.close();
    }
  }

  /** 固定授权范围，但保留实时撤权和实例检查。持久化数据不包含授权凭据。 */
  function bind(scope: DataScope) {
    const { owner, project, signal, expiresAt, isCurrent, authorize } = scope;
    const access = new Set(scope.access);
    if (closed || !isId(owner) || !isId(project) || !Number.isSafeInteger(expiresAt)) {
      throw Error("invalid scope");
    }

    function check(permission: Access) {
      const now = clock();
      if (
        closed ||
        !validTime(now) ||
        now >= expiresAt ||
        signal.aborted ||
        !access.has(permission) ||
        isCurrent() !== true
      ) {
        throw Error("denied");
      }

      return now;
    }

    function current(id: string) {
      return db
        .query<Schedule, [string, string, string]>(
          `SELECT ${fields} FROM arc_schedules WHERE owner = ? AND project = ? AND id = ?`,
        )
        .get(owner, project, id);
    }

    function get(id: string) {
      check("schedule.read");
      if (!isId(id)) {
        throw Error("invalid id");
      }

      return current(id);
    }

    /** 列出仍有效的日程，供重启后重建唤醒计划。只有 waiting 需要安排计时器。 */
    function list() {
      check("schedule.read");
      return db
        .query<Schedule, [string, string]>(
          `SELECT ${fields} FROM arc_schedules
         WHERE owner = ? AND project = ? AND status = 'active' ORDER BY startsAt, id`,
        )
        .all(owner, project);
    }

    /** 到期查询无副作用。休眠期间错过的提醒也会返回，是否补发由宿主决定。 */
    function due() {
      const now = check("schedule.read");
      return db
        .query<Schedule, [string, string, number]>(
          `SELECT ${fields} FROM arc_schedules
         WHERE owner = ? AND project = ? AND status = 'active'
           AND delivery = 'waiting' AND remindAt <= ? ORDER BY remindAt, id`,
        )
        .all(owner, project, now);
    }

    function query(id: string) {
      check("history.read");
      if (!isId(id)) {
        throw Error("invalid id");
      }

      return db
        .query<Change, [string, string, string]>(
          `SELECT ${history} FROM arc_events
         WHERE owner = ? AND project = ? AND id = ? ORDER BY seq`,
        )
        .all(owner, project, id);
    }

    /** 进程可能在发出通知后、保存回执前退出。只交还待核对的操作，不自动重发。 */
    function unconfirmed() {
      check("reminder.dispatch");
      return db
        .query<Change, [string, string]>(
          `SELECT ${history} FROM arc_events AS c
         WHERE c.owner = ? AND c.project = ? AND c.kind = 'claim'
           AND NOT EXISTS (
             SELECT 1 FROM arc_events AS r WHERE r.owner = c.owner AND r.project = c.project
               AND r.claimId = c.operationId
           ) ORDER BY c.seq`,
        )
        .all(owner, project);
    }

    function receipt(operationId: string) {
      return db
        .query<Change & { fingerprint: string }, [string, string, string]>(
          `SELECT ${history}, fingerprint FROM arc_events
         WHERE owner = ? AND project = ? AND operationId = ?`,
        )
        .get(owner, project, operationId);
    }

    /** 只允许核对原投递。旧版的迟到回执仍可记录，但不能改变新计划。 */
    function resolve(change: Resolution) {
      const { id, claimId, expectedRevision, outcome } = change;
      if (!isId(claimId) || !["delivered", "not-delivered"].includes(outcome)) {
        throw Error("invalid resolution");
      }

      const claim = receipt(claimId);
      if (
        !claim ||
        claim.kind !== "claim" ||
        claim.id !== id ||
        claim.revision !== expectedRevision
      ) {
        throw Error("unknown claim");
      }

      const resolved = db
        .query("SELECT 1 FROM arc_events WHERE owner = ? AND project = ? AND claimId = ?")
        .get(owner, project, claimId);
      if (resolved) {
        throw Error("claim resolved");
      }

      // 只改标题会推进日程修订，但仍对应原来的投递。改期或取消会解除这次领取。
      const state = outcome === "delivered" ? "delivered" : "waiting";
      db.run(
        `UPDATE arc_schedules SET delivery = ?, pendingClaim = NULL
           WHERE owner = ? AND project = ? AND id = ? AND pendingClaim = ?`,
        [state, owner, project, id, claimId],
      );

      return claim;
    }

    /** 在同一写事务中读取并比较修订号，防止其他连接在检查和写入之间改期。 */
    function apply(change: Mutation, now: number, remindAt: number | null) {
      const { id, kind } = change;
      if (kind === "resolve") {
        return resolve(change);
      }

      const row = current(id);
      if (kind === "create") {
        if (row) {
          throw Error("schedule exists");
        }
      } else if (!row || row.revision !== change.expectedRevision || row.status !== "active") {
        throw Error("revision conflict");
      }

      if (kind === "claim") {
        // 计时器只是唤醒信号。真正领取时必须再次确认到期、未取消且仍未投递。
        if (!row || row.delivery !== "waiting" || row.remindAt === null || row.remindAt > now) {
          throw Error("not due");
        }

        db.run(
          `UPDATE arc_schedules SET delivery = 'unconfirmed', pendingClaim = ?
                WHERE owner = ? AND project = ? AND id = ?`,
          [change.operationId, owner, project, id],
        );
        return row;
      }

      if (kind === "cancel") {
        db.run(
          `UPDATE arc_schedules SET status = 'cancelled', revision = revision + 1,
                delivery = 'none', pendingClaim = NULL, remindAt = NULL, remindBeforeMinutes = NULL
                WHERE owner = ? AND project = ? AND id = ?`,
          [owner, project, id],
        );
      } else if (row && row.startsAt === change.startsAt && row.remindAt === remindAt) {
        // 仅标题改变，已发送或待核对的提醒不能重新进入队列。
        db.run(
          `UPDATE arc_schedules SET title = ?, revision = revision + 1
             WHERE owner = ? AND project = ? AND id = ?`,
          [change.title, owner, project, id],
        );
      } else {
        const revision = (row?.revision ?? 0) + 1;
        db.run(
          `INSERT INTO arc_schedules
          (owner, project, id, revision, title, startsAt, remindBeforeMinutes, remindAt, status, delivery)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
          ON CONFLICT (owner, project, id) DO UPDATE SET revision = excluded.revision,
            title = excluded.title, startsAt = excluded.startsAt,
            remindBeforeMinutes = excluded.remindBeforeMinutes, remindAt = excluded.remindAt,
            delivery = excluded.delivery, pendingClaim = NULL`,
          [
            owner,
            project,
            id,
            revision,
            change.title,
            change.startsAt,
            change.remindBeforeMinutes,
            remindAt,
            remindAt === null ? "none" : "waiting",
          ],
        );
      }

      return current(id)!;
    }

    /** 先查回执再比较修订。重试已完成的操作不会覆盖此后由用户提交的新版本。 */
    function execute(change: Mutation) {
      const { id, operationId, kind } = change;
      const permission =
        kind === "claim" || kind === "resolve" ? "reminder.dispatch" : "schedule.write";
      check(permission);
      if (
        !isId(id) ||
        !isId(operationId) ||
        (kind !== "create" &&
          (!Number.isSafeInteger(change.expectedRevision) || change.expectedRevision < 1))
      ) {
        throw Error("invalid operation");
      }

      // 摘要计算之前排除非法时间。JSON 序列化会将 NaN 转换为 null。
      const remindAt = kind === "create" || kind === "update" ? reminder(change) : null;
      Object.freeze(change);
      if (authorize(change) !== true) {
        throw Error("denied");
      }

      // 固定字段顺序后做内容比对，不在历史里另存一份日程标题。
      const fingerprint = createHash("sha256").update(JSON.stringify(change)).digest("hex");
      return db
        .transaction(() => {
          const now = check(permission);
          const previous = receipt(operationId);
          if (previous) {
            if (previous.fingerprint !== fingerprint) {
              throw Error("operation conflict");
            }
            const { fingerprint: _, ...event } = previous;
            return { event, replay: true };
          }

          const state = apply(change, now, remindAt);
          const event: Change = {
            id,
            operationId,
            kind,
            revision: state.revision,
            recordedAt: now,
            startsAt: state.startsAt,
            remindAt: state.remindAt,
            claimId: kind === "resolve" ? change.claimId : null,
            outcome: kind === "resolve" ? change.outcome : null,
          };

          db.run(
            `INSERT INTO arc_events
          (owner, project, operationId, fingerprint, id, revision, kind, recordedAt, startsAt, remindAt, claimId, outcome)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              owner,
              project,
              operationId,
              fingerprint,
              id,
              event.revision,
              kind,
              now,
              event.startsAt,
              event.remindAt,
              event.claimId,
              event.outcome,
            ],
          );

          // 等待写锁或写入期间授权可能已过期。抛错会同时回滚日程和历史。
          check(permission);
          return { event, replay: false };
        })
        .immediate();
    }

    // 手动选取每个字段，避免传入的额外属性修改操作类型或替换作用域。
    const identity = ({ id, operationId }: Create | Revision) => ({ id, operationId });
    const revision = (input: Revision) => ({
      ...identity(input),
      expectedRevision: input.expectedRevision,
    });
    const details = ({ title, startsAt, remindBeforeMinutes }: ScheduleInput) => ({
      title,
      startsAt,
      remindBeforeMinutes,
    });

    return {
      schedules: {
        get,
        list,
        due,
        create: (input: Create) =>
          execute({ kind: "create", ...identity(input), ...details(input) }).event,
        update: (input: Update) =>
          execute({ kind: "update", ...revision(input), ...details(input) }).event,
        cancel: (input: Revision) => execute({ kind: "cancel", ...revision(input) }).event,
      },
      events: { query },
      delivery: {
        claim(input: Revision) {
          const { event, replay } = execute({ kind: "claim", ...revision(input) });
          return { acquired: !replay, event };
        },
        unconfirmed,
        resolve: (input: Resolution) =>
          execute({
            kind: "resolve",
            ...revision(input),
            claimId: input.claimId,
            outcome: input.outcome,
          }).event,
      },
    };
  }

  return { bind, close };
}
