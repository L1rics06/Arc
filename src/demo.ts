import assert from "node:assert/strict";
import type { Plan } from "./contracts";
import { createRuntime } from "./runtime";
import { createAuthority } from "./runtime/authority";

/** 用固定合成数据演示拒绝、授权、换版与恢复，返回可供命令行和托盘展示的摘要。 */
export async function demonstrate() {
  const authority = createAuthority();
  const runtime = createRuntime(authority.consume);

  const project = "fixture";
  const task = runtime.plan({ taskId: "example", project, intent: "watch-meetings" });
  const meeting = {
    id: "sync",
    revision: 1,
    title: "项目   例会",
    startsAt: "2026-12-27T15:30:00+08:00",
  };

  const approve = (plan: Plan) =>
    authority.issue(plan, {
      permissions: ["meeting.read", "draft.propose"],
      signal: new AbortController().signal,
      expiresAt: Date.now() + 60000,
    });

  const lines = [`已选择会议草稿能力（${task.capability} v${task.version}）。`];

  try {
    await assert.rejects(runtime.start(task, {}), /denied/);
    lines.push("未授权的启动请求已拒绝。");

    const first = await runtime.start(task, approve(task));
    await runtime.switchVersion(task.capability, 2);
    assert.equal(runtime.inspect(first.generation)?.plan.version, 1);
    lines.push("v2 已通过合成预检。当前任务继续使用 v1，新任务使用 v2。");

    await runtime.publish(project, meeting);
    const draft = runtime.drafts(project)[0]!;
    assert.equal(draft.startsAt, meeting.startsAt);
    assert.equal(draft.title, meeting.title);
    lines.push(`获得本次授权，生成草稿「${draft.title}」 ${draft.startsAt}。`);

    assert.equal(await first.cancel(), "released");
    assert.equal(runtime.inspect(first.generation)?.reason, "cancelled");

    const update = { ...meeting, revision: 2, startsAt: "2026-12-27T16:00:00+08:00" };
    await runtime.publish(project, update);
    assert.equal(runtime.drafts(project)[0], draft);
    lines.push("已停止监听。此时收到的改期消息没有改变原草稿。");

    const resumed = runtime.replan(first.generation);
    assert.equal(resumed.version, 2);
    const second = await runtime.start(resumed, approve(resumed));

    // 重复投递同一修订，确认恢复时重放消息只产生一次更新。
    await runtime.publish(project, update);
    await runtime.publish(project, update);
    assert.equal(await second.cancel(), "released");

    assert.equal(runtime.drafts(project).length, 1);
    assert.equal(runtime.history().filter((e) => e.action === "proposed").length, 2);
    assert.equal(runtime.drafts(project)[0]!.startsAt, update.startsAt);
    assert.equal(runtime.drafts(project)[0]!.title, "项目 例会");
    lines.push(
      `重新授权后，v2 合并标题中的连续空格，草稿「项目 例会」更新至 ${update.startsAt}。重复消息已去重。`,
    );

    await runtime.switchVersion(task.capability, 1);
    assert.equal(runtime.plan(task).version, 1);
    assert.equal(runtime.drafts(project)[0]!.revision, 2);
    lines.push("已切回 v1，现有草稿不变。");

    assert.equal(await runtime.close(), "released");
    lines.push("演示结束，插件已卸载。仅使用合成数据，未创建日程。");

    return lines;
  } finally {
    await runtime.close();
  }
}

if (import.meta.main) {
  console.log((await demonstrate()).join("\n"));
}
