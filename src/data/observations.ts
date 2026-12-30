import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** 单条观察发现的内容部分，由分析插件产出，不含标识信息。 */
export interface Finding {
  category: string;
  topic: string;
  summary: string;
}

/** 一条已入库的观察记录，id 为自增主键，at 为毫秒时间戳。 */
export interface Observation extends Finding {
  id: number;
  at: number;
  app: string;
}

/** 打开存储后可用的操作集合，所有方法在 close 之后拒绝调用。 */
interface ObservationStore {
  list(): Observation[];
  add(app: string, finding: Finding, at: number): void;
  remove(id: number): void;
  clear(): void;
  close(): void;
}

/** 各字段的长度上限，超出即拒绝，不做截断。 */
const MAX_APP = 63;
const MAX_CATEGORY = 16;
const MAX_TOPIC = 40;
const MAX_SUMMARY = 120;

/** 只保留最近 100 条与最近 30 天，两者同时生效。 */
const KEEP_ROWS = 100;
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
// 30 天超过原生定时器上限。分段唤醒也能在休眠或校时后重新核对墙上时间。
const MAX_SLEEP_MS = 60 * 60 * 1000;
const RETRY_MS = 60 * 1000;

interface Retention {
  expired?: () => void;
  now?: () => number;
  after?: (callback: () => void, delay: number) => () => void;
}

/** 清理任务不延长应用寿命，数据库关闭时主动撤销。 */
function schedule(callback: () => void, delay: number) {
  const timer = setTimeout(callback, delay);
  timer.unref();
  return () => clearTimeout(timer);
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS observations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    app TEXT NOT NULL,
    category TEXT NOT NULL,
    topic TEXT NOT NULL,
    summary TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS observations_at ON observations (at DESC, id DESC);
`;

/** 数据库行的一层宽松形状，读取后再逐字段校验。 */
interface ObservationRow {
  id: number;
  at: number;
  app: string;
  category: string;
  topic: string;
  summary: string;
}

/** 只计算路径。无历史记录的用户启动时无需创建目录或数据库。 */
function defaultDbPath(): string {
  const root = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
  return join(root, "Arc", "observations.sqlite");
}

/** 判断字符串是否包含控制字符（码点小于 32 或等于 127）。 */
function hasControlChar(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) {
      return true;
    }
  }

  return false;
}

/** 校验有界文本：非空、去掉首尾空白后仍非空、不超上限且无控制字符。 */
function isValidText(value: unknown, max: number): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= max &&
    value.trim().length >= 1 &&
    !hasControlChar(value)
  );
}

/** 读取一层校验后的文本字段，非法时返回 undefined，便于逐字段校验数据库行。 */
function readText(value: unknown, max: number): string | undefined {
  return isValidText(value, max) ? value : undefined;
}

/** 校验 id 或毫秒时间戳：必须是安全整数范围内的正整数。 */
function isSafePositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** 应用启动时仅接管已有库的保留期限，不读取摘要内容。 */
export function openExistingObservations(file = defaultDbPath(), retention: Retention = {}) {
  if (existsSync(file)) {
    return openDatabase(file, false, retention);
  }
}

/** 首次使用时允许创建存储，也可传入 ":memory:" 或合成临时路径用于测试。 */
export function openObservations(file = defaultDbPath(), retention: Retention = {}) {
  if (file !== ":memory:" && dirname(file) !== ".") {
    mkdirSync(dirname(file), { recursive: true });
  }
  return openDatabase(file, true, retention);
}

/** 裁剪和到期唤醒均归数据库所有，停止观察或关闭记忆页后仍然生效。 */
function openDatabase(file: string, create: boolean, retention: Retention): ObservationStore {
  const { now = Date.now, after = schedule, expired } = retention;
  const db = new Database(file, { readwrite: true, create });
  let release = () => db.close();

  // 初始化中途失败（库文件损坏、磁盘错误）也要先释放句柄再抛错，
  // 否则调用方反复重试时会累积泄漏的文件锁。
  try {
    // secure_delete 让删除的行先清零，避免残留内容留在磁盘页中。
    db.exec("PRAGMA secure_delete = ON;");
    db.exec(SCHEMA);

    let closed = false;
    let cancel: (() => void) | undefined;

    const selectAll = db.prepare(
      "SELECT id, at, app, category, topic, summary FROM observations ORDER BY at DESC, id DESC",
    );
    const selectNewest = db.prepare(
      "SELECT app, category, topic, summary FROM observations ORDER BY at DESC, id DESC LIMIT 1",
    );
    const insert = db.prepare(
      "INSERT INTO observations (app, category, topic, summary, at) VALUES (?, ?, ?, ?, ?)",
    );
    const deleteById = db.prepare("DELETE FROM observations WHERE id = ?");
    const oldest = db.prepare(
      "SELECT at FROM observations WHERE typeof(at) = 'integer' ORDER BY at ASC LIMIT 1",
    );
    const pruneOld = db.prepare("DELETE FROM observations WHERE at <= ?");
    const pruneExtra = db.prepare(
      `DELETE FROM observations WHERE id NOT IN (
         SELECT id FROM observations ORDER BY at DESC, id DESC LIMIT ?
       )`,
    );

    /** close 之后所有操作直接抛错，避免拿到失效句柄继续写入。 */
    function assertOpen(): void {
      if (closed) {
        throw new Error("观察记录存储已关闭");
      }
    }

    /** 逐字段校验数据库行，任何字段非法则整行丢弃（fail closed）。 */
    function toObservation(row: unknown): Observation | undefined {
      if (typeof row !== "object" || row === null) {
        return undefined;
      }

      const r = row as Record<string, unknown>;
      const id = r.id;
      const at = r.at;
      const app = readText(r.app, MAX_APP);
      const category = readText(r.category, MAX_CATEGORY);
      const topic = readText(r.topic, MAX_TOPIC);
      const summary = readText(r.summary, MAX_SUMMARY);

      if (
        app === undefined ||
        category === undefined ||
        topic === undefined ||
        summary === undefined ||
        !isSafePositiveInt(id) ||
        !isSafePositiveInt(at)
      ) {
        return undefined;
      }

      return { id, at, app, category, topic, summary };
    }

    /** 事务内删除已满 30 天的记录并限制条数，通知时只传达列表失效。 */
    const prune = db.transaction(() => {
      const removed = pruneOld.run(now() - KEEP_MS).changes;
      return removed + pruneExtra.run(KEEP_ROWS).changes;
    });

    /** 空库不轮询。每次更改后按最早到期的记录重新安排唯一的定时器。 */
    function reschedule() {
      const first = oldest.get() as { at: number } | null;
      cancel?.();
      cancel = undefined;
      if (first) {
        const delay = Math.max(1, first.at + KEEP_MS - now());
        cancel = after(expire, Math.min(MAX_SLEEP_MS, delay));
      }
    }

    /** 数据库暂时被占用时延后重试。刷新页面时读取失败也会清空旧列表。 */
    function expire() {
      if (closed) {
        return;
      }

      cancel = undefined;
      let refresh = true;
      try {
        refresh = prune() > 0;
        reschedule();
      } catch {
        cancel = after(expire, RETRY_MS);
      }
      if (refresh) {
        expired?.();
      }
    }

    /** 按时间从新到旧返回全部有效记录；读取时同样触发裁剪并过滤非法行。 */
    function list(): Observation[] {
      assertOpen();

      if (prune()) {
        reschedule();
      }

      const rows = selectAll.all() as ObservationRow[];

      const result: Observation[] = [];
      for (const row of rows) {
        const item = toObservation(row);
        if (item) {
          result.push(item);
        }
      }

      return result;
    }

    /** 追加一条记录；输入非法时抛错且不产生任何写入，连续重复内容直接跳过。 */
    function add(app: string, finding: Finding, at: number): void {
      assertOpen();

      // 先确认 finding 本身可用，再解构，避免空值在解构处抛出原生异常。
      if (typeof finding !== "object" || finding === null) {
        throw new Error("观察记录内容非法：finding 必须是对象");
      }

      const { category, topic, summary } = finding;
      if (
        !isValidText(app, MAX_APP) ||
        !isValidText(category, MAX_CATEGORY) ||
        !isValidText(topic, MAX_TOPIC) ||
        !isValidText(summary, MAX_SUMMARY) ||
        !isSafePositiveInt(at)
      ) {
        throw new Error("观察记录字段非法：超出长度上限、含控制字符、纯空白或时间戳无效");
      }

      db.transaction(() => {
        // 裁剪必须先于去重：刚过期的旧记录本就该消失，
        // 若先去重，同样内容的新鲜记录会被它吞掉。
        const cutoff = now() - KEEP_MS;
        pruneOld.run(cutoff);
        if (at <= cutoff) {
          return;
        }

        const newest = selectNewest.get() as {
          app: string;
          category: string;
          topic: string;
          summary: string;
        } | null;
        if (
          newest !== null &&
          newest.app === app &&
          newest.category === category &&
          newest.topic === topic &&
          newest.summary === summary
        ) {
          return;
        }

        insert.run(app, category, topic, summary, at);
        // 读、判、写、裁剪在同一事务内，保证去重判断与写入原子生效。
        pruneExtra.run(KEEP_ROWS);
      })();
      reschedule();
    }

    /** 删除指定 id 的记录；id 非法或不存在时静默忽略（fail closed，无副作用）。 */
    function remove(id: number): void {
      assertOpen();
      if (!isSafePositiveInt(id)) {
        return;
      }

      deleteById.run(id);
      reschedule();
    }

    /** 清空全部记录。 */
    function clear(): void {
      assertOpen();

      db.exec("DELETE FROM observations");
      reschedule();
    }

    /** 关闭数据库句柄；重复调用安全，关闭后其他方法会抛错。 */
    function close(): void {
      if (closed) {
        return;
      }

      closed = true;
      cancel?.();
      // Windows 上 bun:sqlite 的 db.close() 不会释放仍被预处理语句引用的文件句柄，
      // 必须先显式 finalize 全部语句，否则随后删除库文件会报 EBUSY。
      for (const statement of [
        selectAll,
        selectNewest,
        insert,
        deleteById,
        oldest,
        pruneOld,
        pruneExtra,
      ]) {
        statement.finalize();
      }
      db.close();
    }

    // 首次读取之前就清理离线期间过期的记录，即使用户此后再也不打开记忆页。
    release = close;
    prune();
    reschedule();

    return { list, add, remove, clear, close };
  } catch (err) {
    release();
    throw err;
  }
}
