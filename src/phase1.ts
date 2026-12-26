import assert from "node:assert/strict";
import { plan } from "./core/agent";
import { createAuthority } from "./core/authority";
import { catalog } from "./core/builtins";
import { createRuntime } from "./core/runtime";

// 演示宿主只为固定合成数据授权。真实授权交互留给后续入口。
export async function demonstrate() {
  const authority = createAuthority();
  const runtime = createRuntime(authority.consume);
  const project = "fixture";
  const task = plan({ taskId: "example", project, intent: "watch-meetings" }, catalog);
  const meeting = { id: "sync", revision: 1, title: "项目例会", startsAt: "2026-12-27T15:30:00+08:00" };
  const approve = () => authority.issue(task, {
    permissions: ["meeting.read", "draft.propose"],
    signal: new AbortController().signal, expiresAt: Date.now() + 60000,
  });
  const lines = [`已选择会议草稿能力（${task.capability} v${task.version}）。`];
  try {
    await assert.rejects(runtime.start(task, {}), /denied/);
    lines.push("未授权的启动请求已拒绝。");
    const first = await runtime.start(task, approve());
    await runtime.publish(project, meeting);
    const draft = runtime.drafts(project)[0]!;
    assert.equal(draft.startsAt, meeting.startsAt);
    lines.push(`获得本次授权，生成草稿「${draft.title}」 ${draft.startsAt}。`);
    assert.equal(await first.cancel(), "released");
    const update = { ...meeting, revision: 2, startsAt: "2026-12-27T16:00:00+08:00" };
    await runtime.publish(project, update);
    assert.equal(runtime.drafts(project)[0], draft);
    lines.push("已停止监听。此时收到的改期消息没有改变原草稿。");
    const second = await runtime.start(task, approve());
    await runtime.publish(project, update);
    await runtime.publish(project, update);
    assert.equal(await second.cancel(), "released");
    assert.equal(runtime.drafts(project).length, 1);
    assert.equal(runtime.history().filter(e => e.action === "proposed").length, 2);
    assert.equal(runtime.drafts(project)[0]!.startsAt, update.startsAt);
    lines.push(`重新授权后回放改期，草稿更新至 ${update.startsAt}。重复消息已去重。`);
    lines.push("演示结束，插件已卸载。仅使用合成数据，未创建日程。");
    return lines;
  } finally { await runtime.close(); }
}

if (import.meta.main) console.log((await demonstrate()).join("\n"));
