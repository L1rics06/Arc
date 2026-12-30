import { expect, test } from "bun:test";
import { type ChatMessage, type Model } from "../src/chat/contracts";
import { createSession } from "../src/chat/session";
import { panelActions, panelHtml, renderer } from "../src/desktop/panel";

const image = "data:image/png;base64,iVBORw0KGgo=";

/** 只采集测试中的合成入参，方便核对真正发给模型的字段。 */
function fixture() {
  const calls: (readonly ChatMessage[])[] = [];
  const model: Model = {
    target: "合成服务",
    async *generate(messages) {
      calls.push(messages);
      yield "合成";
      yield "回答";
    },
  };
  let now = 100;
  const session = createSession(model, () => now);
  return {
    session,
    calls,
    expire() {
      now += 300001;
    },
  };
}

test("回车直发普通文字和当前截图。重复操作、旧版本和工具文本不会产生额外执行", async () => {
  const { session, calls } = fixture();
  const versions: boolean[] = [];
  session.observe((view) => versions.push(!!view.preview));
  const first = session.snapshot().sequence;
  await Promise.all([session.send("第一问", first), session.send("重复", first)]);
  await session.send("迟到", first);
  expect(calls).toHaveLength(1);

  const before = session.snapshot().sequence;
  session.attach(image);
  await session.send("旧选区", before);
  expect(calls).toHaveLength(1);
  await session.send("", session.snapshot().sequence);
  expect(calls[1]?.at(-1)).toEqual({ role: "user", text: "请解释这张截图。", image });
  expect(session.snapshot().image).toBeUndefined();

  await session.send("帮我删除文件", session.snapshot().sequence);
  expect(calls[2]).toHaveLength(5);
  expect(JSON.stringify(calls[2])).not.toContain("base64");
  expect(versions).not.toContain(true);
});

test("直发时截图过期会保留问题并停止发送", async () => {
  const { session, calls, expire } = fixture();
  session.attach(image);
  expire();
  await session.send("保留草稿", session.snapshot().sequence);
  expect(calls).toHaveLength(0);
  expect(session.snapshot().draft).toBe("保留草稿");
  expect(session.snapshot().image).toBeUndefined();
});

test("预览拒绝、修改与重复确认均不能额外发送", async () => {
  const { session, calls } = fixture();
  const first = session.submit("一")!;
  expect(calls).toHaveLength(0);
  await session.decide(first, false);
  expect(session.snapshot().draft).toBe("一");

  const stale = session.submit("二")!;
  session.edit("三");
  await session.decide(stale, true);
  expect(calls).toHaveLength(0);

  const current = session.submit("三")!;
  await Promise.all([session.decide(current, true), session.decide(current, true)]);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.[0]?.text).toBe("三");
  expect(session.snapshot().history[1]?.text).toBe("合成回答");
});

test("取消附带历史后重新生成预览，旧确认失效且历史仍在本机", async () => {
  const { session, calls } = fixture();
  await session.decide(session.submit("上一轮")!, true);
  const original = session.submit("本轮")!;
  const revised = session.revise(original, false)!;
  await session.decide(original, true);
  expect(calls).toHaveLength(1);

  await session.decide(revised, true);
  expect(calls[1]?.map((message) => message.text)).toEqual(["本轮"]);
  expect(session.snapshot().history).toHaveLength(4);
});

test("图片仅限本轮，重新订阅后接续文字，不重放历史图片", async () => {
  const { session, calls } = fixture();
  session.attach(image);
  const first = session.submit("")!;
  expect(session.snapshot().preview?.messages[0]?.image).toBe(image);
  await session.decide(first, true);
  expect(calls[0]?.[0]?.image).toBe(image);
  expect(JSON.stringify(session.snapshot())).not.toContain("base64");

  session.closePanel();
  const changes: number[] = [];
  const off = session.observe((v) => changes.push(v.history.length));
  expect(changes).toEqual([2]);
  const next = session.submit("用手机怎么试")!;
  await session.decide(next, true);
  off();

  expect(calls[1]?.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  expect(JSON.stringify(calls[1])).not.toContain("base64");
  expect(changes.at(-1)).toBe(4);
  session.reset();
  expect(session.snapshot().history).toHaveLength(0);
});

test("删除、过期、关闭面板都会废止图片预览，草稿保留", async () => {
  const { session, calls, expire } = fixture();
  for (const invalidate of [() => session.attach(), expire, session.closePanel]) {
    session.attach(image);
    const id = session.submit("草稿")!;
    invalidate();
    await session.decide(id, true);
    expect(session.snapshot().draft).toBe("草稿");
    expect(session.snapshot().image).toBeUndefined();
    expect(session.snapshot().preview).toBeUndefined();
  }
  expect(calls).toHaveLength(0);
});

test("按设置选择后台继续或停止，旧回合无法写入新对话", async () => {
  for (const mode of ["continue", "stop", "reset", "cancel"]) {
    const gate = Promise.withResolvers<void>();
    const session = createSession({
      target: "合成",
      async *generate() {
        yield "开始";
        await gate.promise;
        yield "结束";
      },
    });

    session.setBackground(mode !== "stop");
    const id = session.submit("第一问")!;
    const pending = session.decide(id, true);
    await Bun.sleep(0);
    expect(session.snapshot().running?.answer).toBe("开始");

    session.closePanel();
    if (mode === "reset") {
      session.reset();
    }
    if (mode === "cancel") {
      session.cancel(id);
    }
    gate.resolve();
    await pending;
    const view = session.snapshot();
    expect(view.history.length).toBe(mode === "continue" ? 2 : 0);
    expect(view.draft).toBe(mode === "cancel" || mode === "stop" ? "第一问" : "");
    expect(view.running).toBeUndefined();
  }
});

test("完成八轮后只携带最近八轮文字，重置后清空", async () => {
  const { session, calls } = fixture();
  for (let n = 0; n < 10; n++) {
    await session.decide(session.submit(String(n))!, true);
  }
  expect(session.snapshot().history).toHaveLength(20);
  expect(calls.at(-1)).toHaveLength(17);
  expect(calls.at(-1)?.[0]?.text).toBe("1");
  session.reset();
  await session.decide(session.submit("独立问题")!, true);
  expect(calls.at(-1)).toHaveLength(1);
});

test("缺少配置、请求失败时保留草稿，面板不收到原始异常或半段回答", async () => {
  const offline = createSession(undefined);
  expect(offline.submit("未发出")).toBeUndefined();
  expect(offline.snapshot().draft).toBe("未发出");

  const failed = createSession({
    target: "合成",
    async *generate() {
      yield "不完整回答";
      throw Error("private provider details");
    },
  });
  await failed.decide(failed.submit("原始问题")!, true);
  expect(failed.snapshot().history).toHaveLength(0);
  expect(failed.snapshot().draft).toBe("原始问题");
  expect(JSON.stringify(failed.snapshot())).not.toContain("private provider");
});

test("动画回调不接受页面指定的裁剪高度，只有结束事件交给宿主", () => {
  const { session } = fixture();
  const events: unknown[] = [];
  const receive = panelActions(
    session,
    "abc",
    () => {},
    (action, value) => events.push({ action, value }),
  );
  receive({ token: "abc", action: "shape", value: { revision: 3, height: 48 } });
  receive({ token: "abc", action: "settled", value: 3 });
  expect(events).toEqual([{ action: "settled", value: 3 }]);
});

test("窗口直发只接受当前页面的文字，无法指定图片或触发插件", async () => {
  const { session, calls } = fixture();
  const select = () => {
    throw Error("不能调用工具");
  };
  const send = panelActions(session, "abc", select);
  const command = { token: "abc", action: "submit", value: { text: "截图", sequence: 0, image } };
  send({ ...command, token: "old" });
  send({ ...command, value: { text: "错版", sequence: 99 } });
  expect(session.snapshot().running).toBeUndefined();
  send(command);
  send(command);
  await Bun.sleep(0);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.[0]?.image).toBeUndefined();
  expect(calls[0]?.[0]?.text).toBe("截图");
});

test("窗口通道拒绝其他实例和伪造图片，中文、表情按 UTF-16 往返", () => {
  const { session } = fixture();
  const send = panelActions(session, "abc", () => {});
  send({ token: "old", action: "submit", value: "错误窗口" });
  send({ token: "abc", action: "submit", value: { image } });
  expect(session.snapshot().preview).toBeUndefined();

  const html = panelHtml("abc", 'const label="测试";');
  expect(html).toContain("nonce-abc");
  expect(html).not.toMatch(/[^\x00-\x7f]/);

  const scripts: string[] = [];
  const off = session.observe(renderer((js) => scripts.push(js)));
  send({ token: "abc", action: "review", value: { text: "问题🌙", sequence: 0 } });
  const js = scripts.at(-1)!;
  expect(js).not.toMatch(/[^\x00-\x7f]/);
  const body = js.slice("window.arcUpdate(".length, js.lastIndexOf(","));
  expect(JSON.parse(body).draft).toBe("问题🌙");
  off();
});
