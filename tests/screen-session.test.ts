import { expect, test } from "bun:test";
import { type ChatMessage, type Model, type ScreenPort } from "../src/chat/contracts";
import { createSession } from "../src/chat/session";

const image = "data:image/png;base64,iVBORw0KGgo=";

type Calls = { generate: (readonly ChatMessage[])[]; respond: (readonly ChatMessage[])[] };
type ModelOptions = {
  respond?: (string | { tool: "screen.once" })[];
  textOnly?: boolean;
  hold?: Promise<void>;
};

/** 合成模型只记录真正发给它的消息。respond 可产出一项看屏提议，hold 用来让回答挂起。 */
function fakeModel(options: ModelOptions = {}) {
  const calls: Calls = { generate: [], respond: [] };
  const model: Model = {
    target: "合成服务",
    textOnly: options.textOnly,
    async *generate(messages) {
      calls.generate.push(messages);
      await options.hold;
      yield "回答";
    },
    ...(options.respond && {
      async *respond(messages) {
        calls.respond.push(messages);
        for (const item of options.respond ?? []) {
          yield item;
        }
      },
    }),
  };
  return { model, calls };
}

/** 合成的宿主入口。记录每次截屏拿到的取消信号，返回值由用例决定。 */
function fakePort() {
  const life = new AbortController();
  const calls: AbortSignal[] = [];
  let result: Promise<string | undefined> = Promise.resolve(image);
  const port: ScreenPort = {
    generation: 1,
    signal: life.signal,
    capture(signal) {
      calls.push(signal);
      return result;
    },
  };
  return {
    port,
    calls,
    life,
    capture(next: Promise<string | undefined>) {
      result = next;
    },
  };
}

/** 可推进的时钟配合合成模型与入口，装配一个已挂载看屏能力的会话。 */
function fixture(options: ModelOptions = {}) {
  const { model, calls } = fakeModel(options);
  const screen = fakePort();
  let clock = 1_000_000;
  const session = createSession(model, () => clock);
  session.setScreen(screen.port);

  return {
    session,
    calls,
    screen,
    /** 用当前版本号发起看屏，返回请求标识。 */
    request(text = "这是什么") {
      session.requestScreen(text, session.snapshot().sequence);
      return session.snapshot().screenRequest?.id;
    },
    expire() {
      clock += 300_001;
    },
  };
}

test("等待截屏授权期间不会截屏，回车直发和查看范围都被忽略", async () => {
  const { session, calls, screen, request } = fixture();
  const id = request("屏幕上是什么");

  expect(id).toBeDefined();
  expect(session.snapshot().screenRequest?.question).toBe("屏幕上是什么");
  expect(session.snapshot().status).toBe("等待截屏授权");

  await session.send("屏幕上是什么", session.snapshot().sequence);
  session.submit("屏幕上是什么");

  expect(screen.calls).toHaveLength(0);
  expect(calls.generate).toHaveLength(0);
  expect(calls.respond).toHaveLength(0);
  expect(session.snapshot().screenRequest?.id).toBe(id);
});

test("错误标识被忽略，未同意或非布尔值按拒绝处理，都不截屏", async () => {
  const { session, screen, request } = fixture();
  const id = request();

  await session.decideScreen(id! + 1, true);
  expect(session.snapshot().screenRequest?.id).toBe(id);
  expect(screen.calls).toHaveLength(0);

  await session.decideScreen(id!, false);
  expect(session.snapshot().screenRequest).toBeUndefined();
  expect(session.snapshot().image).toBeUndefined();

  await session.decideScreen(request()!, undefined as unknown as boolean);
  expect(session.snapshot().screenRequest).toBeUndefined();

  await session.decideScreen(request()!, "yes" as unknown as boolean);
  expect(session.snapshot().screenRequest).toBeUndefined();
  expect(screen.calls).toHaveLength(0);
});

test("同意后只截屏一次，截图先进入预览而不是直接发送", async () => {
  const { session, calls, screen, request } = fixture();
  const pending = Promise.withResolvers<string | undefined>();
  screen.capture(pending.promise);
  const id = request("屏幕上是什么");

  const deciding = session.decideScreen(id!, true);
  expect(screen.calls).toHaveLength(1);
  expect(session.snapshot().status).toBe("正在截取主屏…");
  expect(session.snapshot().image).toBeUndefined();

  // 截屏进行中：重复同意、再次看屏和回车直发都不能触发第二次截屏或发送。
  await session.decideScreen(id!, true);
  session.requestScreen("再来一次", session.snapshot().sequence);
  await session.send("屏幕上是什么", session.snapshot().sequence);
  expect(screen.calls).toHaveLength(1);
  expect(calls.generate).toHaveLength(0);

  pending.resolve(image);
  await deciding;

  const view = session.snapshot();
  expect(view.image).toBe(image);
  expect(view.preview?.screen).toBe(true);
  expect(view.preview?.messages.at(-1)?.text).toBe("屏幕上是什么");
  expect(view.preview?.messages.at(-1)?.image).toBe(image);
  expect(view.status).toBe("等待确认");
});

test("发送屏幕截图需要第二次确认，退回或旧确认都不会发给模型", async () => {
  const { session, calls, request } = fixture();
  await session.decideScreen(request()!, true);
  const preview = session.snapshot().preview!;
  expect(preview.screen).toBe(true);

  // 改变前文选择后得到新预览，受保护标记保留，旧确认随即失效。
  const revised = session.revise(preview.id, false);
  expect(revised).not.toBe(preview.id);
  expect(session.snapshot().preview?.screen).toBe(true);
  await session.decide(preview.id, true);
  expect(calls.generate).toHaveLength(0);
  expect(session.snapshot().image).toBe(image);

  await session.decide(revised!, false);
  expect(session.snapshot().image).toBeUndefined();
  expect(calls.generate).toHaveLength(0);

  await session.decideScreen(request("屏幕上是什么")!, true);
  await session.decide(session.snapshot().preview!.id, true);
  expect(calls.generate).toHaveLength(1);
  expect(calls.generate[0]?.at(-1)?.image).toBe(image);
  expect(session.snapshot().image).toBeUndefined();
  expect(session.snapshot().history.map((message) => message.role)).toEqual(["user", "assistant"]);
});

test("插件卸载会作废等待中的请求，并中止进行中的截屏，迟到的图片不回填", async () => {
  const { session, screen, request } = fixture();
  request();
  session.setScreen(undefined);
  expect(session.snapshot().screenRequest).toBeUndefined();
  expect(session.snapshot().screenAvailable).toBe(false);

  // 重新挂载后让截屏挂起，再卸载。
  session.setScreen(screen.port);
  const pending = Promise.withResolvers<string | undefined>();
  screen.capture(pending.promise);
  const deciding = session.decideScreen(request()!, true);
  const signal = screen.calls[0]!;
  session.setScreen(undefined);
  expect(signal.aborted).toBe(true);

  pending.resolve(image);
  await deciding;
  expect(session.snapshot().image).toBeUndefined();
  expect(session.snapshot().preview).toBeUndefined();
});

test("运行时撤销入口与卸载等效，入口失效后看屏能力关闭", async () => {
  const { session, screen, request } = fixture();

  // 等待授权时撤销入口信号，请求随之消失，与卸载效果相同。
  request();
  screen.life.abort();
  expect(session.snapshot().screenRequest).toBeUndefined();
  expect(session.snapshot().screenAvailable).toBe(false);

  // 换新入口重新发起，截屏进行中撤销并丢弃迟到的图片。
  const second = fakePort();
  session.setScreen(second.port);
  const pending = Promise.withResolvers<string | undefined>();
  second.capture(pending.promise);
  const deciding = session.decideScreen(request()!, true);

  second.life.abort();
  expect(second.calls[0]?.aborted).toBe(true);
  expect(session.snapshot().screenAvailable).toBe(false);

  pending.resolve(image);
  await deciding;
  expect(session.snapshot().image).toBeUndefined();

  request("这是什么");
  expect(session.snapshot().screenRequest).toBeUndefined();
});

test("同名入口重新挂载后，旧请求的标识不能触发截屏", async () => {
  const { session, screen, request } = fixture();
  const id = request();

  session.setScreen(undefined);
  session.setScreen(screen.port);
  await session.decideScreen(id!, true);

  expect(screen.calls).toHaveLength(0);
  expect(session.snapshot().image).toBeUndefined();
});

test("切换模型会作废进行中的看屏，旧授权不转移", async () => {
  const { session, screen, request } = fixture();
  const pending = Promise.withResolvers<string | undefined>();
  screen.capture(pending.promise);
  const deciding = session.decideScreen(request()!, true);
  const next = fakeModel();

  expect(session.useModel(next.model)).toBe(true);
  expect(screen.calls[0]?.aborted).toBe(true);

  pending.resolve(image);
  await deciding;
  expect(session.snapshot().image).toBeUndefined();
  expect(session.snapshot().target).toBe(next.model.target);
});

test("授权等待超过五分钟后再同意也不截屏", async () => {
  const { session, screen, request, expire } = fixture();
  const id = request();

  expire();
  await session.decideScreen(id!, true);

  expect(screen.calls).toHaveLength(0);
  expect(session.snapshot().status).toBe("看屏请求已过期，请重试。");
  expect(session.snapshot().screenRequest).toBeUndefined();
});

test("截屏失败只给出通用提示，不含底层错误，之后可以重新发起", async () => {
  const { session, screen, request } = fixture();
  screen.capture(Promise.reject(new Error("C:\\private\\capture.log 详细堆栈")));

  await session.decideScreen(request()!, true);
  expect(session.snapshot().status).toBe("截屏失败，请重试。");
  expect(session.snapshot().status).not.toContain("private");
  expect(session.snapshot().image).toBeUndefined();

  screen.capture(Promise.resolve(image));
  await session.decideScreen(request()!, true);
  expect(session.snapshot().preview?.screen).toBe(true);
});

test("截屏被取消或超时返回空结果时不产生附件", async () => {
  const { session, screen, request } = fixture();
  screen.capture(Promise.resolve(undefined));

  await session.decideScreen(request()!, true);

  expect(session.snapshot().status).toBe("截屏已停止或超时，请重试。");
  expect(session.snapshot().image).toBeUndefined();
  expect(session.snapshot().preview).toBeUndefined();
});

test("模型提议看屏时先征得同意，确认后仍要经过预览才会带图发送", async () => {
  const { session, calls, screen } = fixture({ respond: [{ tool: "screen.once" }] });
  const question = "帮我分析这个数据";

  await session.send(question, session.snapshot().sequence);

  const view = session.snapshot();
  expect(calls.respond).toHaveLength(1);
  expect(calls.generate).toHaveLength(0);
  expect(view.running).toBeUndefined();
  expect(view.screenRequest?.question).toBe(question);
  expect(view.history).toHaveLength(0);
  expect(screen.calls).toHaveLength(0);

  await session.decideScreen(view.screenRequest!.id, true);
  expect(session.snapshot().preview?.screen).toBe(true);

  await session.decide(session.snapshot().preview!.id, true);
  expect(calls.generate[0]?.at(-1)?.text).toBe(question);
  expect(calls.generate[0]?.at(-1)?.image).toBe(image);
});

test("模型提议后又补充文字时整回合报错，不留下看屏请求", async () => {
  const { session, screen } = fixture({ respond: [{ tool: "screen.once" }, "补一句"] });

  await session.send("帮我分析这个数据", session.snapshot().sequence);

  expect(session.snapshot().screenRequest).toBeUndefined();
  expect(session.snapshot().history).toHaveLength(0);
  expect(session.snapshot().draft).toBe("帮我分析这个数据");
  expect(screen.calls).toHaveLength(0);
});

test("纯文字模型或未挂载入口时没有看屏能力，请求被忽略", () => {
  const screen = fakePort();
  const blind = createSession(fakeModel({ textOnly: true }).model);
  blind.setScreen(screen.port);
  expect(blind.snapshot().screenAvailable).toBe(false);
  blind.requestScreen("这是什么", blind.snapshot().sequence);
  expect(blind.snapshot().screenRequest).toBeUndefined();

  const bare = createSession(fakeModel().model);
  expect(bare.snapshot().screenAvailable).toBe(false);
  bare.requestScreen("这是什么", bare.snapshot().sequence);
  expect(bare.snapshot().screenRequest).toBeUndefined();
  expect(screen.calls).toHaveLength(0);
});

test("看屏请求不能越过版本号、回答进行中、手动选区和已有预览", async () => {
  const gate = Promise.withResolvers<void>();
  const { session, screen } = fixture({ hold: gate.promise });

  session.requestScreen("这是什么", session.snapshot().sequence - 1);
  expect(session.snapshot().screenRequest).toBeUndefined();

  const sending = session.send("慢一点", session.snapshot().sequence);
  expect(session.snapshot().running).toBeDefined();
  session.requestScreen("这是什么", session.snapshot().sequence);
  expect(session.snapshot().screenRequest).toBeUndefined();
  gate.resolve();
  await sending;

  // 已有手动选区时不能覆盖它。
  session.attach(image);
  session.requestScreen("这是什么", session.snapshot().sequence);
  expect(session.snapshot().screenRequest).toBeUndefined();
  expect(session.snapshot().image).toBe(image);

  session.submit("这是哪一段");
  expect(session.snapshot().preview).toBeDefined();
  session.requestScreen("这是什么", session.snapshot().sequence);
  expect(session.snapshot().screenRequest).toBeUndefined();
  expect(screen.calls).toHaveLength(0);
});

test("取消和修改草稿都会作废等待中的授权", () => {
  const { session, request } = fixture();
  const id = request();

  session.cancel(id!);
  expect(session.snapshot().screenRequest).toBeUndefined();
  expect(session.snapshot().status).toBe("看屏已取消。");

  request();
  session.edit("这是什么东西");
  expect(session.snapshot().screenRequest).toBeUndefined();
  expect(session.snapshot().status).toBe("内容已修改，请重新核对。");
  expect(session.snapshot().draft).toBe("这是什么东西");
});

test("收起面板和重置对话都会作废看屏任务", async () => {
  const { session, screen, request } = fixture();
  request();
  session.closePanel();
  expect(session.snapshot().screenRequest).toBeUndefined();

  const pending = Promise.withResolvers<string | undefined>();
  screen.capture(pending.promise);
  const deciding = session.decideScreen(request()!, true);
  session.reset();
  expect(screen.calls[0]?.aborted).toBe(true);
  pending.resolve(image);
  await deciding;
  expect(session.snapshot().image).toBeUndefined();
  expect(session.snapshot().preview).toBeUndefined();

  request();
  session.reset();
  expect(session.snapshot().screenRequest).toBeUndefined();
});
