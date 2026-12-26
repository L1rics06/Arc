import assert from "node:assert/strict";
import { mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Meeting } from "./contracts";
import { openDataCore } from "./data";
import type { DataScope, Mutation } from "./data/contracts";
import { createRuntime } from "./runtime";
import { createAuthority } from "./runtime/authority";

const project = "fixture";
const meeting: Meeting = {
  id: "weekly",
  revision: 1,
  title: "  合成例会  ",
  startsAt: "2026-12-28T15:00:00+08:00",
};
const time = (hm: string) => Date.parse("2026-12-28T" + hm + ":00+08:00");

/** 现有插件只生成草稿。卸载后，演示宿主独立决定是否保存。 */
async function draftMeeting() {
  const authority = createAuthority();
  const host = createRuntime(authority.consume);

  try {
    const plan = host.plan({ taskId: "watch", project, intent: "watch-meetings" });
    const ticket = authority.issue(plan, {
      permissions: ["meeting.read", "draft.propose"],
      expiresAt: Date.now() + 60_000,
      signal: new AbortController().signal,
    });

    const task = await host.start(plan, ticket);
    await host.publish(project, meeting, task.generation);
    assert.equal(await task.cancel(), "released");

    const draft = host.drafts(project)[0];
    assert.ok(draft);
    return draft;
  } finally {
    await host.close();
  }
}

/** 每次打开都由合成宿主授予新范围。旧会话的信号和凭据不入库。 */
function scope(access: DataScope["access"], authorize: (change: Mutation) => boolean): DataScope {
  return {
    owner: "fixture",
    project,
    access,
    expiresAt: time("23:59"),
    signal: new AbortController().signal,
    isCurrent: () => true,
    authorize,
  };
}

/** 以两次独立确认模拟创建和改期，重复提交沿用同一操作标识。 */
async function save(path: string) {
  const draft = await draftMeeting();
  const store = openDataCore(path, () => time("10:00"));
  try {
    const { schedules } = store.bind(
      scope(["schedule.write"], (action) => {
        if (action.kind !== "create" && action.kind !== "update") {
          return false;
        }

        const approvedTime = action.kind === "create" ? time("15:00") : time("16:00");
        return (
          action.id === meeting.id &&
          action.title === "合成例会" &&
          action.startsAt === approvedTime &&
          action.remindBeforeMinutes === 30
        );
      }),
    );

    const input = {
      operationId: "create",
      id: draft.id,
      title: draft.title,
      startsAt: Date.parse(draft.startsAt),
      remindBeforeMinutes: 30,
    };
    const initial = schedules.create(input);
    assert.equal(initial.remindAt, time("14:30"));
    console.log("会议插件已卸载。合成宿主单独确认 15:00 例会，提前 30 分钟提醒。");

    const move = {
      ...input,
      operationId: "move",
      expectedRevision: initial.revision,
      startsAt: time("16:00"),
    };
    const changed = schedules.update(move);
    assert.deepEqual(schedules.update(move), changed);
    console.log("改到 16:00。重复提交返回相同回执，关闭数据库。");
  } finally {
    store.close();
  }
}

/** 合成投递只验证领取与回执，不发送系统通知。 */
function restore(path: string) {
  let now = time("14:30");
  const store = openDataCore(path, () => now);
  try {
    const data = store.bind(
      scope(
        ["schedule.read", "history.read", "reminder.dispatch"],
        (action) =>
          action.id === meeting.id && (action.kind === "claim" || action.kind === "resolve"),
      ),
    );

    const old = { id: meeting.id, expectedRevision: 1, operationId: "old" };
    assert.deepEqual(data.schedules.due(), []);
    assert.throws(() => data.delivery.claim(old), /revision conflict/);
    console.log("新进程已打开数据库。14:30 的旧回调被拒绝。");

    now = time("15:30");
    const [item] = data.schedules.due();
    assert.ok(item);
    const claim = { id: item.id, expectedRevision: item.revision, operationId: "send" };
    assert.equal(data.delivery.claim(claim).acquired, true);
    assert.equal(data.delivery.claim(claim).acquired, false);

    data.delivery.resolve({
      ...claim,
      claimId: claim.operationId,
      operationId: "ack",
      outcome: "delivered",
    });
    assert.deepEqual(data.schedules.due(), []);
    assert.equal(data.events.query(item.id).length, 4);
    console.log("15:30 仅模拟投递一次。创建、改期、领取和确认共四条历史记录。");
  } finally {
    store.close();
  }
}

/** 用新进程模拟重启，验证恢复过程不依赖上一轮的内存、授权或时钟。 */
async function runDemo() {
  const folder = mkdtempSync(join(tmpdir(), "arc-demo-"));
  const path = join(folder, "fixture.sqlite");

  try {
    await save(path);

    const child = Bun.spawnSync([process.execPath, import.meta.path, "--restore", path], {
      stdout: "inherit",
      stderr: "inherit",
    });
    assert.equal(child.exitCode, 0);
  } finally {
    if (await Bun.file(path).exists()) {
      unlinkSync(path);
    }
    rmdirSync(folder);
  }
}

if (import.meta.main) {
  if (process.argv[2] === "--restore") {
    const path = process.argv[3];
    assert.ok(path && (await Bun.file(path).exists()));
    restore(path);
  } else {
    await runDemo();
  }
}
