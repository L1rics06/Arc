import { afterEach, expect, test } from "bun:test";
import { plan } from "../src/agent";
import type { Loaders, Plugin } from "../src/contracts";
import { createRuntime } from "../src/runtime";
import { createAuthority } from "../src/runtime/authority";
import { catalog, loaders } from "../src/runtime/builtins";
import { discover } from "../src/runtime/manifest";

const request = { taskId: "watch", project: "demo", intent: "watch-meetings" };
const task = plan(request, catalog);
const meeting = {
  id: "weekly",
  revision: 1,
  title: "  合成例会  ",
  startsAt: "2026-12-27T15:30:00+08:00",
};

const hosts = new Set<ReturnType<typeof createRuntime>>();

afterEach(async () => {
  for (const host of hosts) {
    await host.close();
  }
  hosts.clear();
});

/** 每个用例创建独立宿主，允许替换加载函数来控制失败和撤权的时机。 */
function harness(load?: () => Promise<Plugin>) {
  const registry: Loaders = load ? new Map([["meeting.draft@1", load]]) : loaders;
  const { issue, consume } = createAuthority();
  const host = createRuntime(consume, registry);
  hosts.add(host);

  const grant = (controller = new AbortController(), expiresAt = Date.now() + 60000) =>
    issue(task, {
      permissions: ["meeting.read", "draft.propose"],
      signal: controller.signal,
      expiresAt,
    });

  return { host, issue, grant };
}

test("仅选唯一意图，清单拒绝动态入口、重复与未知权限", () => {
  const item = catalog[0]!;
  expect(Object.isFrozen(item.permissions)).toBe(true);

  for (const value of [
    [item, item],
    [{ ...item, entry: "./other.ts" }],
    [{ ...item, permissions: ["network"] }],
    [{ ...item, permissions: ["meeting.read", "meeting.read"] }],
  ]) {
    expect(() => discover(JSON.stringify(value))).toThrow();
  }

  expect(() => plan(request, [])).toThrow("unknown");
  expect(() => plan(request, [item, { ...item, id: "second" }])).toThrow("ambiguous");
  expect(() => plan({ ...request, project: "../demo" }, catalog)).toThrow("invalid");
  expect(Object.keys(task).sort()).toEqual([
    "capability",
    "epoch",
    "intent",
    "project",
    "taskId",
    "version",
  ]);
});

test("未授权、越权、撤回、过期、项目或版本不匹配均不加载插件", async () => {
  let loads = 0;
  const { host, grant, issue } = harness(async () => {
    loads++;
    return () => {};
  });

  const controller = new AbortController();
  const partial = issue(task, {
    permissions: ["meeting.read"],
    expiresAt: Date.now() + 5000,
    signal: controller.signal,
  });
  await expect(host.start(task, partial)).rejects.toThrow("denied");

  controller.abort();
  for (const token of [{}, grant(controller), grant(undefined, Date.now() - 100)]) {
    await expect(host.start(task, token)).rejects.toThrow("denied");
  }

  await expect(host.start({ ...task, project: "other" }, grant())).rejects.toThrow("denied");
  await expect(host.start({ ...task, version: 2 }, grant())).rejects.toThrow();

  expect(loads).toBe(0);
  expect(host.history().every((e) => e.action === "denied")).toBe(true);
});

test("内置能力按项目订阅、去重、取消、重新授权和恢复，草稿独立存在", async () => {
  const { host, grant } = harness();
  const token = grant();
  const first = await host.start(task, token);

  await host.publish("other", meeting);
  expect(host.drafts("other")).toHaveLength(0);

  await host.publish("demo", meeting);
  await host.publish("demo", meeting);
  expect(host.drafts("demo")[0]?.title).toBe("合成例会");
  expect(host.history().filter((e) => e.action === "proposed")).toHaveLength(1);

  await Promise.all([first.cancel(), first.cancel()]);
  const next = { ...meeting, revision: 2, title: "改期" };
  await host.publish("demo", next);
  expect(host.drafts("demo")[0]?.revision).toBe(1);

  await expect(host.start(task, token)).rejects.toThrow("denied");
  const second = await host.start(task, grant());
  expect(second.generation).toBeGreaterThan(first.generation);

  // 旧句柄再次取消时，同名的新任务应继续处理改期。
  await first.cancel();
  await host.publish("demo", next);
  expect(host.drafts("demo")[0]?.title).toBe("改期");
  expect(JSON.stringify(host.history())).not.toContain("改期");
  expect(host.history().filter((e) => e.action === "released")).toHaveLength(1);
});

test("加载期间撤权，迟到模块不能安装订阅", async () => {
  const loading = Promise.withResolvers<Plugin>();
  const entered = Promise.withResolvers<void>();

  const { host, grant } = harness(() => {
    entered.resolve();
    return loading.promise;
  });

  const auth = new AbortController();
  const pending = host.start(task, grant(auth));
  await entered.promise;

  auth.abort();
  await expect(pending).rejects.toThrow();

  // 撤权已经完成，此时加载器才返回插件入口。
  let calls = 0;
  loading.resolve(() => {
    calls++;
  });
  await Promise.resolve();

  expect(calls).toBe(0);
  expect(host.history().map((e) => e.action)).toEqual(["loading", "revoked", "released"]);
});

test("异步处理期间撤权，迟到草稿被丢弃，监听和清理只执行一次", async () => {
  const pending = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let released = 0;

  const { host, grant } = harness(async () => (scope) => {
    scope.onDispose(() => {
      released++;
    });

    scope.onMeeting(async (input) => {
      entered.resolve();
      await pending.promise;
      return input;
    });
  });

  const auth = new AbortController();
  const session = await host.start(task, grant(auth));
  const publish = host.publish("demo", meeting);
  await entered.promise;

  // 先撤权再让处理器返回，覆盖提交前最后一次权限检查。
  auth.abort();
  pending.resolve();
  await Promise.all([publish, session.done]);

  expect(host.drafts("demo")).toBeEmpty();
  expect(host.history().map((e) => e.action)).toContain("discarded");
  expect(released).toBe(1);
});

test("新版本先完成，旧回调和冲突重放都不覆盖新值", async () => {
  const gate = Promise.withResolvers<void>();
  const { host, grant } = harness(async () => (scope) => {
    scope.onMeeting(async (input) => {
      if (input.revision === 1) {
        await gate.promise;
      }
      return input;
    });
  });

  // 让修订 1 的回调停在等待点，等修订 2 提交后再放行。
  await host.start(task, grant());
  const old = host.publish("demo", meeting);
  await host.publish("demo", { ...meeting, revision: 2, title: "新值" });
  gate.resolve();
  await old;

  await expect(host.publish("demo", { ...meeting, revision: 2 })).rejects.toThrow();
  expect(host.drafts("demo")[0]?.title).toBe("新值");
  expect(host.history().map((e) => e.action)).toContain("discarded");
});

test("半初始化故障清理订阅，后续可重新挂载", async () => {
  let attempts = 0;
  let cleared = 0;
  let aborted = false;

  const { host, grant } = harness(async () => (scope) => {
    scope.onDispose(() => {
      cleared++;
      aborted = scope.signal.aborted;
    });

    scope.onMeeting((input) => input);
    if (!attempts++) {
      throw Error("private sample");
    }
  });

  await expect(host.start(task, grant())).rejects.toThrow("activation failed");
  expect(cleared).toBe(1);
  expect(aborted).toBe(true);
  await host.publish("demo", meeting);
  expect(host.drafts("demo")).toBeEmpty();

  await host.start(task, grant());
  await host.publish("demo", meeting);
  expect(host.drafts("demo")).toHaveLength(1);
  expect(JSON.stringify(host.history())).not.toContain("private sample");
});

test("清理失败隔离能力，禁止重新激活", async () => {
  const { host, grant } = harness(async () => (scope) => {
    scope.onMeeting((input) => input);
    scope.onDispose(() => {
      throw Error("cleanup failed");
    });
  });

  const run = await host.start(task, grant());
  expect(await run.cancel()).toBe("quarantined");
  expect(host.history().at(-1)?.action).toBe("quarantined");
  await expect(host.start(task, grant())).rejects.toThrow("unavailable");
});

test("清理超时明确标为残留，拒绝新实例", async () => {
  const { issue, consume } = createAuthority();
  const gate = Promise.withResolvers<void>();
  const registry: Loaders = new Map([
    [
      "meeting.draft@1",
      async () => (scope) => {
        scope.onMeeting((input) => input);
        scope.onDispose(() => gate.promise);
      },
    ],
  ]);

  const host = createRuntime(consume, registry, 50);
  hosts.add(host);
  const grant = () =>
    issue(task, {
      permissions: catalog[0]!.permissions,
      signal: new AbortController().signal,
      expiresAt: Date.now() + 5000,
    });

  try {
    const session = await host.start(task, grant());
    expect(await session.cancel()).toBe("quarantined");
    await expect(host.start(task, grant())).rejects.toThrow("unavailable");
  } finally {
    gate.resolve();
  }
});

test("并行任务相互独立，重复挂载被拒，根关闭后不能继续发布", async () => {
  const { host, grant, issue } = harness();
  const second = plan({ ...request, taskId: "second", project: "other" }, catalog);
  const other = issue(second, {
    permissions: catalog[0]!.permissions,
    expiresAt: Date.now() + 5000,
    signal: new AbortController().signal,
  });

  const first = await host.start(task, grant());
  await expect(host.start(task, grant())).rejects.toThrow("unavailable");
  const live = await host.start(second, other);

  await first.cancel();
  await host.publish("other", meeting);
  expect(host.drafts("demo")).toHaveLength(0);
  expect(host.drafts("other")).toHaveLength(1);

  await host.close();
  expect(await live.done).toBe("released");
  await expect(host.publish("other", meeting)).rejects.toThrow("closed");
  expect(host.drafts("other")).toHaveLength(1);
});

test("有效授权到期后自动卸载", async () => {
  const { host, grant } = harness();
  const live = await host.start(task, grant(undefined, Date.now() + 200));

  expect(await live.done).toBe("released");
  expect(host.history().map((e) => e.action)).toContain("expired");

  await host.publish("demo", meeting);
  expect(host.drafts("demo")).toHaveLength(0);
});
