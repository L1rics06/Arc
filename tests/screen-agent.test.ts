import { expect, test } from "bun:test";
import { answer, decide } from "../src/chat/agent";
import { type ChatMessage, type Model } from "../src/chat/contracts";
import { shouldProposeScreen } from "../src/chat/policies";

/** 组装带调用记录的合成模型；计数器挂在返回对象本身，生成器内的递增对断言可见。 */
function fakeModel(
  respondItems?: (string | { tool: "screen.once" })[],
  generateText = "生成回答",
): Model & { respondCalls: number; generateCalls: number } {
  const model: Model & { respondCalls: number; generateCalls: number } = {
    target: "合成服务",
    respondCalls: 0,
    generateCalls: 0,
    async *generate() {
      model.generateCalls++;
      yield generateText;
    },
  };
  if (respondItems) {
    model.respond = async function* () {
      model.respondCalls++;
      for (const item of respondItems) {
        yield item;
      }
    };
  }
  return model;
}

/** 收集 decide 事件序列，错误向上抛出由用例断言。 */
async function collect(events: AsyncIterable<unknown>) {
  const seen: unknown[] = [];
  for await (const event of events) {
    seen.push(event);
  }
  return seen;
}

function turn(text: string, image?: string): readonly ChatMessage[] {
  const message: ChatMessage = image ? { role: "user", text, image } : { role: "user", text };
  return [message];
}

test("明确截图请求与独立指代问句本地提议，不消耗模型调用", async () => {
  const model = fakeModel([{ tool: "screen.once" }]);
  const events = await collect(
    decide(model, turn("帮我截图看看这个报错"), true, new AbortController().signal),
  );
  expect(events).toEqual([{ kind: "propose", tool: "screen.once" }]);
  expect(model.respondCalls).toBe(0);
  expect(model.generateCalls).toBe(0);

  const deictic = await collect(
    decide(model, turn("这是什么软件"), true, new AbortController().signal),
  );
  expect(deictic).toEqual([{ kind: "propose", tool: "screen.once" }]);
  expect(model.generateCalls).toBe(0);
});

test("带历史或否定的模糊问句交给模型，正文文本永不被解析成工具", async () => {
  const model = fakeModel(['{"tool":"screen.once"} 这是文字']);
  const followup: readonly ChatMessage[] = [
    { role: "user", text: "上一轮问题" },
    { role: "assistant", text: "上一轮回答" },
    { role: "user", text: "这是什么" },
  ];
  const events = await collect(decide(model, followup, true, new AbortController().signal));
  expect(model.respondCalls).toBe(1);
  expect(events).toEqual([
    { kind: "delta", text: '{"tool":"screen.once"} 这是文字' },
    { kind: "answer" },
  ]);

  const negated = fakeModel(["好的"]);
  const refused = await collect(
    decide(negated, turn("不用截图了，直接告诉我"), true, new AbortController().signal),
  );
  expect(refused).toEqual([{ kind: "delta", text: "好的" }, { kind: "answer" }]);
  expect(negated.respondCalls).toBe(1);
});

test("respond 的提议只在完整流结束后被确认，文本增量原样流出", async () => {
  const model = fakeModel([{ tool: "screen.once" }]);
  const events = await collect(
    decide(model, turn("帮我分析这个数据"), true, new AbortController().signal),
  );
  expect(events).toEqual([{ kind: "propose", tool: "screen.once" }]);

  const talking = fakeModel(["正在", "思考"]);
  const streamed = await collect(
    decide(talking, turn("今天天气如何"), true, new AbortController().signal),
  );
  expect(streamed).toEqual([
    { kind: "delta", text: "正在" },
    { kind: "delta", text: "思考" },
    { kind: "answer" },
  ]);
  expect(talking.generateCalls).toBe(0);
});

test("畸形输出被拒绝：混合、重复、提前补文、多余键", async () => {
  const mixed = fakeModel(["先看看", { tool: "screen.once" }]);
  await expect(
    collect(decide(mixed, turn("帮我分析这个报错"), true, new AbortController().signal)),
  ).rejects.toBeInstanceOf(Error);

  const duplicate = fakeModel([{ tool: "screen.once" }, { tool: "screen.once" }]);
  await expect(
    collect(decide(duplicate, turn("帮我分析这个报错"), true, new AbortController().signal)),
  ).rejects.toBeInstanceOf(Error);

  const late = fakeModel([{ tool: "screen.once" }, "补一句"]);
  await expect(
    collect(decide(late, turn("帮我分析这个报错"), true, new AbortController().signal)),
  ).rejects.toBeInstanceOf(Error);

  const extra = fakeModel([{ tool: "screen.once", id: 1 } as unknown as { tool: "screen.once" }]);
  await expect(
    collect(decide(extra, turn("帮我分析这个报错"), true, new AbortController().signal)),
  ).rejects.toBeInstanceOf(Error);
});

test("未启用屏幕、textOnly 或已附截图时只走纯文本", async () => {
  const disabled = fakeModel([{ tool: "screen.once" }]);
  const events = await collect(
    decide(disabled, turn("帮我截图"), false, new AbortController().signal),
  );
  expect(events).toEqual([{ kind: "delta", text: "生成回答" }, { kind: "answer" }]);
  expect(disabled.respondCalls).toBe(0);
  expect(disabled.generateCalls).toBe(1);

  const blind = Object.assign(fakeModel([{ tool: "screen.once" }]), { textOnly: true });
  const textEvents = await collect(
    decide(blind, turn("这是什么软件"), true, new AbortController().signal),
  );
  expect(textEvents).toEqual([{ kind: "delta", text: "生成回答" }, { kind: "answer" }]);
  expect(blind.generateCalls).toBe(1);

  const attached = fakeModel([{ tool: "screen.once" }]);
  const image = "data:image/png;base64,iVBORw0KGgo=";
  const withImage = await collect(
    decide(attached, turn("这是什么", image), true, new AbortController().signal),
  );
  expect(withImage).toEqual([{ kind: "delta", text: "生成回答" }, { kind: "answer" }]);
  expect(attached.generateCalls).toBe(1);
});

test("缺少 respond 时退回 generate，保留长度上限与中止传播", async () => {
  const plain: Model = {
    target: "合成服务",
    async *generate() {
      yield "x".repeat(32_769);
    },
  };
  await expect(
    collect(decide(plain, turn("长问题"), true, new AbortController().signal)),
  ).rejects.toBeInstanceOf(Error);
  await expect(
    collect(answer(plain, turn("长问题"), new AbortController().signal)),
  ).rejects.toBeInstanceOf(Error);

  // respond 在中途挂起后中止：已流出的文本会被丢弃，异常向上传播。
  const gate = Promise.withResolvers<void>();
  const calls = { respond: 0, generate: 0 };
  const chatty: Model & { respond?: unknown } = {
    target: "合成服务",
    async *generate() {
      calls.generate++;
      yield "不应到达";
    },
    respond: async function* () {
      calls.respond++;
      yield "先吐";
      await gate.promise;
      yield "半段";
    },
  };
  const controller = new AbortController();
  const pending = collect(
    decide(Object.assign(chatty, calls), turn("慢慢说"), true, controller.signal),
  );
  // 显式给中止原因，避免依赖各运行时默认 AbortError 的继承关系。
  controller.abort(new Error("用户停止"));
  gate.resolve();
  await expect(pending).rejects.toBeInstanceOf(Error);
  expect(calls.generate).toBe(0);
});

test("生成路径的增量也按 delta 事件流出，回合以 answer 结束", async () => {
  const model: Model = {
    target: "合成服务",
    async *generate() {
      yield "第一段";
      yield "第二段";
    },
  };
  const events = await collect(decide(model, turn("普通问题"), true, new AbortController().signal));
  expect(events).toEqual([
    { kind: "delta", text: "第一段" },
    { kind: "delta", text: "第二段" },
    { kind: "answer" },
  ]);
});

test("本地规则：明确的截屏请求与首问指代直接提议", () => {
  // 请求语气或本身就是短命令：直接提议，不消耗模型调用。
  for (const text of ["帮我截个图", "看看我的屏幕", "看看当前屏幕上是什么"]) {
    expect(shouldProposeScreen(text, turn(text))).toBe(true);
  }

  // 不带任何前文的首问「这是什么」指向屏幕，直接提议。
  expect(shouldProposeScreen("这是什么", turn("这是什么"))).toBe(true);
  expect(shouldProposeScreen("这是什么软件？", turn("这是什么软件？"))).toBe(true);
});

test("常见指代首问和截屏命令只请求授权，聊天中提到截图不弹本地授权", async () => {
  const model = fakeModel(["文字回答"]);
  const signal = new AbortController().signal;

  for (const text of [
    "这个是什么？",
    "这个是什么东西？",
    "那个是啥软件",
    "麻烦帮我截张图看看这是什么东西",
    "截图，告诉我这是什么",
  ]) {
    expect(await collect(decide(model, turn(text), true, signal))).toEqual([
      { kind: "propose", tool: "screen.once" },
    ]);
  }
  expect(model.respondCalls).toBe(0);
  expect(model.generateCalls).toBe(0);

  for (const text of ["截图在哪里", "截图是什么", "帮我找截图", "截图是黑的", "别帮我截图"]) {
    expect(shouldProposeScreen(text, turn(text))).toBe(false);
  }

  const followup = [...turn("上一个问题"), ...turn("这个是什么？")];
  expect(shouldProposeScreen("这个是什么？", followup)).toBe(false);
});

test("本地规则：过去式、否定与讨论性提及一律交给模型", () => {
  // 过去式描述的是已经发生的事，不是请求。
  for (const text of ["截图发给我了", "我刚才截了图你看看"]) {
    expect(shouldProposeScreen(text, turn(text))).toBe(false);
  }

  // 否定与叫停：用户明确拒绝截屏动作。
  for (const text of ["不要截图，直接说", "关掉截图功能", "暂停截屏"]) {
    expect(shouldProposeScreen(text, turn(text))).toBe(false);
  }

  // 正文提到截图话题或询问截图方法，不是请求截屏。
  for (const text of [
    "我在写一篇讲截图工具的文章，帮我看看第二段通不通顺",
    "怎么截图",
    "如何截屏？",
    "看看我的屏幕录像",
  ]) {
    expect(shouldProposeScreen(text, turn(text))).toBe(false);
  }

  // 带前文的指代问句可能追问上一轮文字，交给模型结合上下文判断。
  const followup: readonly ChatMessage[] = [
    { role: "user", text: "上一轮问题" },
    { role: "assistant", text: "上一轮回答" },
    { role: "user", text: "这是什么" },
  ];
  expect(shouldProposeScreen("这是什么", followup)).toBe(false);
});
