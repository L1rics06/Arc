import { test, expect, afterEach } from "bun:test";
import { createAuthority } from "../src/core/authority";
import { loaders } from "../src/core/builtins";
import type { Plan, Plugin, Scope } from "../src/core/contracts";
import { createRuntime } from "../src/core/runtime";

const capability = "meeting.draft";
const project = "demo";
const meeting = { id: "weekly", revision: 1, title: "  产品   例会  ", startsAt: "2026-12-27T15:30:00+08:00" };
const hosts = new Set<ReturnType<typeof createRuntime>>();
afterEach(async () => {
  for (const host of hosts) await host.close();
  hosts.clear();
});

function setup(v1?: Plugin, v2?: Plugin, ms = 2000) {
  const { issue, consume } = createAuthority();
  const sources = new Map(loaders);
  if (v1) sources.set(capability + "@1", async () => v1);
  if (v2) sources.set(capability + "@2", async () => v2);
  const host = createRuntime(consume, sources, ms);
  hosts.add(host);
  const plan = (taskId = "first") => host.plan({ taskId, project, intent: "watch-meetings" });
  const grant = (task: Plan) => issue(task, {
    permissions: ["meeting.read", "draft.propose"],
    signal: new AbortController().signal, expiresAt: Date.now() + 60000,
  });
  const start = (task = plan()) => host.start(task, grant(task));
  return { host, plan, grant, start };
}

test("新任务使用新版本，回切保留已接单版本，旧凭据不能跨路由代次恢复", async () => {
  const { host, plan, grant, start } = setup();
  const before = plan("later");
  const unused = grant(before);
  const old = await start();
  await host.switchVersion(capability, 2);
  expect(host.drafts(project)).toBeEmpty();
  expect(host.inspect(old.generation)?.plan.version).toBe(1);
  await expect(host.start(before, unused)).rejects.toThrow("unavailable");
  const next = await start(plan("second"));
  await expect(host.publish(project, meeting)).rejects.toThrow("ambiguous");
  await expect(host.publish("other", meeting, old.generation)).rejects.toThrow("unavailable");
  await host.publish(project, meeting, old.generation);
  expect(host.drafts(project)[0]?.title).toBe("产品   例会");
  await host.switchVersion(capability, 1);
  await host.publish(project, { ...meeting, revision: 2 }, next.generation);
  expect(host.drafts(project)[0]?.title).toBe("产品 例会");
  expect(host.inspect(next.generation)?.plan.version).toBe(2);
  expect(plan("later")).toEqual({ ...before, epoch: 2 });
  await expect(host.start(plan("later"), unused)).rejects.toThrow("denied");
  expect(host.changes().map(c => c.to)).toEqual([2, 1]);
  expect(host.versions().filter(v => v.active).map(v => v.version)).toEqual([1]);
});

test("切换期间仍可接单，竞争切换被拒，旧版本在途结果不能覆盖新修订", async () => {
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  const staged = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  let probes = 0;
  const { host, start, plan } = setup(scope => {
    scope.onMeeting(async m => { started.resolve(); await pending.promise; return m; });
  }, scope => {
    scope.onMeeting(async m => {
      if (m.id === "preflight") { probes++; staged.resolve(); await ready.promise; }
      return m;
    });
  });
  const change = host.switchVersion(capability, 2);
  await staged.promise;
  await expect(host.switchVersion(capability, 2)).rejects.toThrow("busy");
  const old = await start();
  const message = host.publish(project, meeting);
  await started.promise;
  const snapshot = host.inspect(old.generation)!;
  expect(snapshot.inFlight).toBe(1);
  expect(Object.isFrozen(snapshot) && Object.isFrozen(snapshot.plan) && Object.isFrozen(snapshot.permissions)).toBe(true);
  ready.resolve();
  await change;
  const second = await start(plan("next"));
  await host.publish(project, { ...meeting, title: "改期", revision: 2 }, second.generation);
  pending.resolve();
  await message;
  expect(probes).toBe(1);
  expect(host.drafts(project)[0]?.title).toBe("改期");
  expect(host.inspect(old.generation)).toMatchObject({ inFlight: 0, lastOutcome: "discarded", status: "running" });
  expect(snapshot.inFlight).toBe(1);
  expect(host.list("other")).toBeEmpty();
});

test("候选初始化或输出异常不影响现有路由，清理成功后可重试", async () => {
  let attempt = 0;
  const order: number[] = [];
  const { host, plan } = setup(undefined, scope => {
    scope.onDispose(() => { order.push(1); });
    scope.onDispose(async () => { await Promise.resolve(); order.push(2); });
    attempt++;
    if (attempt === 1) throw Error("private");
    if (attempt === 2) return;
    scope.onMeeting(m => attempt === 3 ? { ...m, title: "" } : m);
    if (attempt === 4) scope.onMeeting(m => m);
  });
  await expect(host.switchVersion(capability, 3)).rejects.toThrow("invalid");
  for (let i = 0; i < 4; i++) {
    await expect(host.switchVersion(capability, 2)).rejects.toThrow("preflight failed");
    expect(plan().epoch).toBe(0);
    expect(plan().version).toBe(1);
  }
  await host.switchVersion(capability, 2);
  expect(order).toEqual([2,1,2,1,2,1,2,1,2,1]);
  expect(host.list()).toBeEmpty();
  expect(JSON.stringify(host.changes())).not.toContain("private");
});

test("预检与回收同时失败时隔离候选版本，保留原版本", async () => {
  const { host, start } = setup(undefined, scope => {
    scope.onDispose(() => { throw Error("dispose"); });
    throw Error("mount");
  });
  await expect(host.switchVersion(capability, 2)).rejects.toThrow("quarantined");
  expect(host.versions().find(v => v.version === 2)?.quarantined).toBe(true);
  await expect(host.switchVersion(capability, 2)).rejects.toThrow("unavailable");
  await start();
  await host.publish(project, meeting);
  expect(host.drafts(project)).toHaveLength(1);
});

test("关闭时中止候选并等清理，禁止迟到的路由提交和登记", async () => {
  const staged = Promise.withResolvers<Scope>();
  let cleaned = 0;
  const { host, plan } = setup(undefined, scope => {
    scope.onDispose(() => { cleaned++; });
    scope.onMeeting(async m => {
      staged.resolve(scope);
      await new Promise<void>(resolve => scope.signal.addEventListener("abort", () => resolve()));
      return m;
    });
  });
  const changing = host.switchVersion(capability, 2);
  const scope = await staged.promise;
  const close = host.close();
  expect(host.close()).toBe(close);
  await expect(changing).rejects.toThrow();
  await close;
  expect(cleaned).toBe(1);
  expect(plan().version).toBe(1);
  expect(() => scope.onDispose(() => {})).toThrow("closed");
  await expect(host.switchVersion(capability, 2)).rejects.toThrow("closed");
});

test("加载中可按代次取消，重新规划需要新授权，迟到取消不影响同名任务", async () => {
  const entered = Promise.withResolvers<void>();
  const draining = Promise.withResolvers<void>();
  let mounts = 0;
  const { host, start, plan, grant } = setup(async scope => {
    scope.onDispose(() => draining.promise);
    scope.onMeeting(m => m);
    if (mounts++ === 0) {
      entered.resolve();
      await new Promise<void>(resolve => scope.signal.addEventListener("abort", () => resolve()));
    }
  });
  const original = plan();
  const ticket = grant(original);
  const first = host.start(original, ticket);
  await entered.promise;
  const current = host.list(project)[0]!;
  expect(current.status).toBe("loading");
  expect(() => host.replan(current.generation)).toThrow();
  const cancel = host.cancel(current.generation);
  expect(host.inspect(current.generation)).toMatchObject({ status: "stopping", reason: "cancelled" });
  draining.resolve();
  await expect(first).rejects.toThrow("activation failed");
  expect(await cancel).toBe("released");
  expect(host.inspect(current.generation)).toMatchObject({ status: "finished", reason: "cancelled", cleanup: "released" });
  await host.switchVersion(capability, 2);
  const resumed = host.replan(current.generation);
  expect(resumed.version).toBe(2);
  await expect(host.start(resumed, ticket)).rejects.toThrow("denied");
  const second = await start(resumed);
  await host.cancel(current.generation);
  await expect(host.publish(project, meeting, current.generation)).rejects.toThrow("unavailable");
  expect(host.inspect(second.generation)?.status).toBe("running");
});

test("清理按逆序逐项执行，异常仍释放其他资源，只停止同版兄弟实例", async () => {
  const order: number[] = [];
  let count = 0;
  const { host, start, plan } = setup(scope => {
    const first = !count++;
    scope.onMeeting(m => m);
    scope.onDispose(() => { order.push(1); });
    scope.onDispose(async () => {
      await Promise.resolve();
      order.push(2);
      if (first) throw Error("private");
    });
  });
  const a = await start();
  const b = await start(plan("b"));
  await host.switchVersion(capability, 2);
  const c = await start(plan("c"));
  expect(await a.cancel()).toBe("quarantined");
  expect(await b.done).toBe("released");
  expect(host.inspect(b.generation)?.reason).toBe("isolated");
  expect(host.inspect(c.generation)?.status).toBe("running");
  expect(order).toEqual([2,1,2,1]);
  await expect(host.switchVersion(capability, 1)).rejects.toThrow("unavailable");
  expect(() => host.replan(a.generation)).toThrow();
});

test("单次处理失败保留订阅，重放可恢复，终态上限不会挤掉运行中的任务", async () => {
  let count = 0;
  const { host, start, plan } = setup(scope => {
    scope.onMeeting(m => {
      if (!count++) throw Error("private");
      return m;
    });
  });
  const live = await start();
  await expect(host.publish(project, meeting)).rejects.toThrow("proposal failed");
  expect(host.inspect(live.generation)).toMatchObject({ status: "running", lastOutcome: "proposal-failed", inFlight: 0 });
  await host.publish(project, meeting);
  for (let i = 0; i < 520; i++) await host.start(plan("other"), {}).catch(() => {});
  expect(host.list().length).toBe(129);
  expect(host.history().length).toBe(512);
  expect(host.inspect(live.generation)?.lastOutcome).toBe("proposed");
  expect(host.inspect(2)).toBeUndefined();
  expect(await host.cancel(live.generation)).toBe("released");
});

test("预检超时禁止路由提交，迟到结果无效", async () => {
  const gate = Promise.withResolvers<void>();
  const { host, plan } = setup(undefined, scope => {
    scope.onMeeting(async m => { await gate.promise; return m; });
  }, 50);
  try {
    await expect(host.switchVersion(capability, 2)).rejects.toThrow("quarantined");
    expect(plan().epoch).toBe(0);
    expect(host.changes()[0]?.result).toBe("quarantined");
  } finally { gate.resolve(); }
});

test("在途处理超时标为残留，关闭宿主后迟到结果不得写入", async () => {
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const { host, start } = setup(scope => {
    scope.onMeeting(async m => { entered.resolve(); await gate.promise; return m; });
  }, undefined, 50);
  const live = await start();
  const pending = host.publish(project, meeting);
  await entered.promise;
  try {
    expect(await live.cancel()).toBe("quarantined");
    expect(host.inspect(live.generation)?.cleanup).toBe("quarantined");
    expect(await host.close()).toBe("quarantined");
  } finally { gate.resolve(); await pending; }
  expect(host.drafts(project)).toBeEmpty();
  expect(host.history().at(-1)?.action).toBe("quarantined");
});

test("初始化卡住后撤销信号，迟到登记被拒，清理结果独立于超时原因", async () => {
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<Scope>();
  const { host, start } = setup(async scope => {
    entered.resolve(scope);
    await gate.promise;
  }, undefined, 50);
  const pending = start();
  const scope = await entered.promise;
  try {
    await expect(pending).rejects.toThrow("activation failed");
    expect(scope.signal.aborted).toBe(true);
    expect(host.list()[0]).toMatchObject({ reason: "timeout", status: "finished", cleanup: "quarantined" });
    expect(() => scope.onMeeting(m => m)).toThrow("closed");
  } finally { gate.resolve(); }
});
