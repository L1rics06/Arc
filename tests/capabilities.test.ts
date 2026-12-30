import { expect, test } from "bun:test";
import { Context } from "cordis";
import type { Expression, Value } from "../src/capabilities";
import { activity, notifications } from "../src/demo-focus";
import { focus } from "../src/plugins/focus";
import { type Provider, prepare } from "../src/runtime/capabilities";

const call = (id: string) => ({ op: "call", id, version: 1 }) as const;
const constrain = (id: string) => ({ op: "constrain", id, version: 1 }) as const;
const quiet = constrain("notifications.quiet");

function grant() {
  const controller = new AbortController();
  return { signal: controller.signal, allows: () => true, revoke: () => controller.abort() };
}

/** 用字符串模拟识别和翻译，整个用例不会读取图片或访问网络。 */
function translation() {
  const calls: string[] = [];
  function step(id: string, run: (value: Value) => Value, effects: string[] = []): Provider {
    return {
      ...call(id),
      input: "string",
      output: id === "local" ? "boolean" : "string",
      effects,
      resources: [id],
      run(value) {
        calls.push(id);
        return run(value);
      },
    };
  }

  const providers = [
    step("attachment", (value) => value, ["attachment.read"]),
    step("ocr", (value) => String(value).trim()),
    step("local", (value) => value === "hello"),
    step("dictionary", () => "你好"),
    step("online", () => "外发结果", ["network.send"]),
  ];
  const translate: Expression = {
    op: "define",
    name: "translate",
    body: {
      op: "compose",
      first: call("ocr"),
      then: { op: "choose", test: call("local"), yes: call("dictionary"), no: call("online") },
    },
  };
  const tree: Expression = { op: "compose", first: call("attachment"), then: translate };
  return { tree, calls, providers };
}

test("表达式可往返 JSON 和再次组合，预览保留所有分支，授权只核验实际路径", async () => {
  const ctx = new Context();
  const { tree, providers, calls } = translation();
  const plan = prepare(JSON.parse(JSON.stringify(tree)), providers);
  expect(plan.contract.dependencies.at(-1)).toMatchObject({
    id: "online",
    effects: ["network.send"],
    resources: ["online"],
  });
  expect(calls).toEqual([]);

  const local = plan.mount(ctx, " hello ", {
    ...grant(),
    allows: (dependency) => {
      expect(dependency.id).not.toBe("online");
      return true;
    },
  });
  expect(await local.result).toBe("你好");
  expect(calls).toEqual(["attachment", "ocr", "local", "dictionary"]);
  local.dispose();

  const denied = plan.mount(ctx, "other", {
    ...grant(),
    allows: (dependency) => !dependency.effects.includes("network.send"),
  });
  await expect(denied.result).rejects.toThrow("denied");
  expect(await denied.done).toEqual({ reason: "failed", cleanup: "released" });
  expect(calls).not.toContain("online");
  await ctx.fiber.dispose();
});

test("未执行的分支也检查版本、端口和字段，拒绝循环与伪造效应", () => {
  const { tree, providers, calls } = translation();
  const invalid = [
    { ...call("ocr"), effects: [] },
    { op: "compose", first: call("local"), then: call("ocr") },
    { op: "choose", test: call("local"), yes: tree, no: { ...call("online"), version: 2 } },
    { op: "choose", test: call("local"), yes: tree, no: call("local") },
    { op: "unknown" },
    { op: "watch", id: "ocr", version: 1 },
  ];
  const cycle: Record<string, unknown> = { op: "define", name: "loop" };
  cycle.body = cycle;
  for (const expression of [...invalid, cycle]) {
    expect(() => prepare(expression as Expression, providers)).toThrow();
  }
  expect(() => prepare(tree, [...providers, providers[0]!])).toThrow("duplicate");
  expect(calls).toEqual([]);
});

test("准备后修改原树、清单和实现不影响已检查的组合", async () => {
  const ctx = new Context();
  const ref = { ...call("text"), id: "text" };
  const provider = {
    ...call("text"),
    input: "string" as const,
    output: "string" as const,
    effects: ["text.read"],
    resources: [],
    run: () => "old",
  };
  const plan = prepare(ref, [provider]);

  ref.id = "another";
  provider.effects.length = 0;
  provider.run = () => "new";
  const instance = plan.mount(ctx, "input", grant());
  expect(plan.contract.dependencies[0]?.effects).toEqual(["text.read"]);
  expect(await instance.result).toBe("old");
  await ctx.fiber.dispose();
});

test("独立 Cordis 插件重叠静音，卸载只撤销自己的贡献，保留期间的用户修改", async () => {
  const root = new Context();
  const game = activity("game");
  const meeting = activity("meeting");
  const notices = notifications();
  const gaming = prepare(focus(game.ref), [game.provider, notices.provider]);
  const attending = prepare(focus(meeting.ref), [meeting.provider, notices.provider]);

  game.set(true);
  const fiber = root.inject([], async (ctx) => {
    await gaming.mount(ctx, null, grant()).result;
  });
  await fiber;
  const session = attending.mount(root, null, grant());
  await session.result;
  const late = [...game.listeners][0]!;

  game.set(true);
  meeting.set(true);
  expect(notices.count()).toBe(2);
  await fiber.dispose();
  late();
  expect(game.listeners.size).toBe(0);
  expect(notices.count()).toBe(1);
  expect(notices.quiet()).toBe(true);

  notices.preference.quiet = true;
  meeting.set(false);
  expect(notices.count()).toBe(0);
  expect(notices.quiet()).toBe(true);
  notices.preference.quiet = false;
  expect(notices.quiet()).toBe(false);
  meeting.set(true);
  await root.fiber.dispose();
  expect(await session.done).toEqual({ reason: "disposed", cleanup: "released" });
  expect(meeting.listeners.size).toBe(0);
  expect(notices.count()).toBe(0);
});

test("触发时重新授权，运行中撤权或拒绝时退出整个实例", async () => {
  const ctx = new Context();
  const game = activity("game");
  const notices = notifications();
  const plan = prepare(focus(game.ref), [game.provider, notices.provider]);
  const denied = plan.mount(ctx, null, { ...grant(), allows: (item) => item.op === "watch" });
  await denied.result;

  game.set(true);
  expect(await denied.done).toEqual({ reason: "failed", cleanup: "released" });
  expect(game.listeners.size).toBe(0);
  expect(notices.count()).toBe(0);

  const access = grant();
  const active = plan.mount(ctx, null, access);
  await active.result;
  expect(notices.count()).toBe(1);
  access.revoke();
  expect(notices.count()).toBe(0);
  expect(game.listeners.size).toBe(0);
  expect(await active.done).toEqual({ reason: "revoked", cleanup: "released" });
  expect(() => plan.mount(ctx, null, access)).toThrow();
  await ctx.fiber.dispose();
});

test("中途失败逆序释放，某项清理失败仍释放其余项，重复退出不重复清理", async () => {
  const ctx = new Context();
  const released: string[] = [];
  function resource(id: string): Provider {
    return {
      ...constrain(id),
      effects: ["restrict"],
      resources: [id],
      acquire() {
        if (id === "third") {
          throw Error("setup failed");
        }
        return () => {
          released.push(id);
          if (id === "second") {
            throw Error("cleanup failed");
          }
        };
      },
    };
  }
  const tree: Expression = {
    op: "sequence",
    first: { op: "sequence", first: constrain("first"), then: constrain("second") },
    then: constrain("third"),
  };
  const plan = prepare(tree, ["first", "second", "third"].map(resource));
  const instance = plan.mount(ctx, null, grant());

  await expect(instance.result).rejects.toThrow("setup failed");
  instance.dispose();
  expect(() => plan.mount(ctx, null, grant())).toThrow("quarantined");
  await ctx.fiber.dispose();
  expect(released).toEqual(["second", "first"]);
  expect(await instance.done).toEqual({ reason: "failed", cleanup: "quarantined" });
});

test("获取约束时同步发生撤权，补做释放并如实报告失败", async () => {
  const ctx = new Context();
  const access = grant();
  let releases = 0;
  const provider: Provider = {
    ...quiet,
    effects: ["restrict"],
    resources: ["notifications"],
    acquire() {
      access.revoke();
      return () => {
        releases++;
        throw Error("cleanup failed");
      };
    },
  };

  const instance = prepare(quiet, [provider]).mount(ctx, null, access);
  await expect(instance.result).rejects.toThrow();
  expect(await instance.done).toEqual({ reason: "revoked", cleanup: "quarantined" });
  expect(releases).toBe(1);
  await ctx.fiber.dispose();
});

test("计算返回时复查授权与输出类型，阻止后续步骤", async () => {
  const ctx = new Context();
  const notices = notifications();
  const response = Promise.withResolvers<Value>();
  let allowed = true;
  const provider: Provider = {
    ...call("query"),
    effects: ["query.read"],
    resources: [],
    input: "string",
    output: "unit",
    run: () => response.promise,
  };
  const tree: Expression = { op: "compose", first: call("query"), then: quiet };
  const plan = prepare(tree, [provider, notices.provider]);

  expect(() => plan.mount(ctx, null, grant())).toThrow("invalid capability value");
  const instance = plan.mount(ctx, "input", {
    ...grant(),
    allows: (item) => item.id !== "query" || allowed,
  });
  allowed = false;
  response.resolve("wrong type");
  await expect(instance.result).rejects.toThrow("denied");

  const invalid = plan.mount(ctx, "input", grant());
  await expect(invalid.result).rejects.toThrow("invalid capability value");
  expect(notices.count()).toBe(0);
  await ctx.fiber.dispose();
});

test("异步计算期间先退出再进入，旧结果无法触发新约束", async () => {
  const ctx = new Context();
  const game = activity("game");
  const notices = notifications();
  const first = Promise.withResolvers<null>();
  const signals: AbortSignal[] = [];
  const wait: Provider = {
    ...call("wait"),
    input: "unit",
    output: "unit",
    resources: [],
    effects: [],
    run(_, signal) {
      signals.push(signal);
      return signals.length === 1 ? first.promise : null;
    },
  };
  const plan = prepare(
    {
      op: "during",
      condition: game.ref,
      body: { op: "compose", first: call("wait"), then: quiet },
    },
    [game.provider, wait, notices.provider],
  );
  const instance = plan.mount(ctx, null, grant());
  await instance.result;

  game.set(true);
  game.set(false);
  game.set(true);
  first.resolve(null);
  await Bun.sleep(0);
  expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
  expect(notices.count()).toBe(1);

  instance.dispose();
  expect(signals[1]?.aborted).toBe(true);
  expect(notices.count()).toBe(0);
  await ctx.fiber.dispose();
});
