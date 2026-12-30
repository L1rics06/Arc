import { expect, test } from "bun:test";
import type { SessionView } from "../src/chat/contracts";
import type { ChatSession } from "../src/chat/session";
import { panelActions } from "../src/desktop/panel";
import { pastedAttachment } from "../src/runtime/png";

/** 拼出能通过结构检查的最小 PNG：签名、IHDR、一个字节的 IDAT 与 IEND。 */
function png(width: number, height: number) {
  const chunk = (type: string, body: number[]) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    return Buffer.concat([length, Buffer.from(type), Buffer.from(body), Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", [...ihdr]),
    chunk("IDAT", [0]),
    Buffer.from("0000000049454e44ae426082", "hex"),
  ]);
}

const head = "data:image/png;base64,";

test("粘贴的数据地址还原字节后走与截图相同的检查，返回宿主规范化的附件", () => {
  const bytes = png(640, 480);
  const data = pastedAttachment(head + bytes.toString("base64"));

  // 断言：返回宿主自己拼出的数据地址，与页面提交的内容字节一致。
  expect(data).toBe(head + bytes.toString("base64"));
  expect(Buffer.from(data.slice(head.length), "base64").equals(bytes)).toBe(true);
});

test("不是 PNG 数据地址、结构损坏或超出像素上限的粘贴内容一律拒绝", () => {
  const good = png(640, 480);
  const cases: unknown[] = [
    undefined,
    42,
    {},
    "https://example.invalid/a.png",
    head,
    head + "not base64!",
    head + good.toString("base64").slice(0, 40),
    head + png(4000, 4000).toString("base64"),
    head + png(0, 480).toString("base64"),
    "data:image/jpeg;base64," + good.toString("base64"),
    head + Buffer.concat([Buffer.from([0x88]), good.subarray(1)]).toString("base64"),
  ];
  for (const value of cases) {
    expect(() => pastedAttachment(value)).toThrow();
  }
});

/** 只实现 panelActions 用到的方法的假会话，记录调用。 */
function fakeSession(state: Partial<SessionView> = {}) {
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const session = {
    snapshot: () => ({ sequence: 7, ...state }) as SessionView,
    requestScreen: (...args: unknown[]) => calls.push({ name: "requestScreen", args }),
    decideScreen: async (...args: unknown[]) => calls.push({ name: "decideScreen", args }),
  };
  return { session: session as unknown as ChatSession, calls };
}

test("粘贴只在空闲时把字符串交给宿主，忙碌、待确认或非字符串都不转发", () => {
  const data = head + png(10, 10).toString("base64");
  const idle = fakeSession();
  const pasted: unknown[] = [];
  const actions = panelActions(
    idle.session,
    "tok",
    () => {
      throw new Error("粘贴不应触发选区工具");
    },
    undefined,
    undefined,
    undefined,
    (value) => pasted.push(value),
  );

  // 操作：正确令牌与字符串放行；其他令牌、非字符串被忽略。
  actions({ token: "tok", action: "paste", value: data });
  actions({ token: "else", action: "paste", value: data });
  actions({ token: "tok", action: "paste", value: { image: data } });
  actions({ token: "tok", action: "paste" });

  // 断言：只有第一条到达宿主，且原样是页面提交的字符串。
  expect(pasted).toEqual([data]);
  expect(idle.calls).toBeEmpty();

  // 回答中、待确认或等待截屏授权时不再接收新附件。
  for (const state of [
    { running: { id: 1, question: "q", answer: "" } },
    { preview: { id: 2, messages: [] } },
    { screenRequest: { id: 3, question: "q" } },
  ]) {
    const busy = fakeSession(state);
    panelActions(
      busy.session,
      "tok",
      () => {},
      undefined,
      undefined,
      undefined,
      (value) => pasted.push(value),
    )({ token: "tok", action: "paste", value: data });
    expect(pasted).toHaveLength(1);
  }
});
