import { expect, test } from "bun:test";
import type { SessionView } from "../src/chat/contracts";
import type { ChatSession } from "../src/chat/session";
import { asciiScript, panelActions, panelHtml, panelLabels, renderer } from "../src/desktop/panel";

/** 记录宿主动作的假会话，只实现 panelActions 需要的方法。 */
function fakeSession(state: Partial<SessionView> = {}) {
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const session = {
    snapshot: () => ({ sequence: 7, screenAvailable: true, ...state }) as SessionView,
    submit: (...args: unknown[]) => calls.push({ name: "submit", args }),
    send: async (...args: unknown[]) => calls.push({ name: "send", args }),
    edit: (...args: unknown[]) => calls.push({ name: "edit", args }),
    revise: (...args: unknown[]) => calls.push({ name: "revise", args }),
    decide: async (...args: unknown[]) => calls.push({ name: "decide", args }),
    cancel: (...args: unknown[]) => calls.push({ name: "cancel", args }),
    attach: (...args: unknown[]) => calls.push({ name: "attach", args }),
    reset: () => calls.push({ name: "reset", args: [] }),
    requestScreen: (...args: unknown[]) => calls.push({ name: "requestScreen", args }),
    requestSearch: (...args: unknown[]) => calls.push({ name: "requestSearch", args }),
    decideScreen: async (...args: unknown[]) => calls.push({ name: "decideScreen", args }),
  };
  return { session: session as unknown as ChatSession, calls };
}

test("面板只能提交问题，旧版看屏和检索按钮的命令不再生效", () => {
  const { session, calls } = fakeSession();
  const actions = panelActions(session, "tok", () => {});
  actions({ token: "tok", action: "screen", value: { text: "这是什么", sequence: 7 } });
  actions({ token: "tok", action: "search", value: { text: "检索词", sequence: 7 } });
  actions({ token: "tok", action: "submit", value: { text: "这是什么", sequence: 7 } });
  expect(calls).toEqual([{ name: "send", args: ["这是什么", 7] }]);

  calls.length = 0;
  for (const bad of [
    { token: "tok", action: "screen", value: { text: "这是什么", sequence: 6 } },
    { token: "tok", action: "screen", value: { sequence: 7 } },
    { token: "tok", action: "screen", value: "这是什么" },
    { token: "else", action: "screen", value: { text: "x", sequence: 7 } },
    undefined,
    "submit",
  ]) {
    actions(bad);
  }
  expect(calls).toBeEmpty();
});

test("输入框仅通过加号展开手动附件，保留两种提议的授权对话框", () => {
  const html = panelHtml("test", "");
  expect(html).toContain('id="add"');
  expect(html).toContain('aria-controls="tools" aria-expanded="false"');
  expect(html).toContain('id="tools" hidden');
  expect(html).not.toContain('id="screen"');
  expect(html).not.toContain('id="search"');
  expect(html).toContain('id="screenAsk"');
  expect(html).toContain('id="searchAsk"');
});

test("截屏授权绑定当前请求，缺省按拒绝处理", () => {
  const { session, calls } = fakeSession({ screenRequest: { id: 9, question: "这是什么？" } });
  const actions = panelActions(session, "tok", () => {});
  actions({ token: "tok", action: "screenDecide", value: { id: 9, allow: true } });
  actions({ token: "tok", action: "screenDecide", value: { id: 10, allow: true } });
  actions({ token: "tok", action: "screenDecide", value: { id: 9 } });
  actions({ token: "tok", action: "screenDecide", value: { id: 9, allow: "true" } });
  actions({ token: "tok", action: "screenDecide", value: 9 });
  actions({ token: "tok", action: "screenDecide" });
  expect(calls).toEqual([
    { name: "decideScreen", args: [9, true] },
    { name: "decideScreen", args: [9, false] },
    { name: "decideScreen", args: [9, false] },
  ]);
});

test("渲染脚本携带看屏开关、授权请求和截图预览标记", () => {
  const sent: string[] = [];
  const push = renderer((js) => sent.push(js));
  const view = {
    sequence: 3,
    target: "deepseek-flash",
    history: [],
    draft: "",
    background: false,
    status: "",
    image: "data:image/png;base64,AAAA",
    screenAvailable: true,
    screenRequest: { id: 5, question: "这是什么" },
  } as SessionView;
  push(view);
  expect(sent[0]).toContain('"screenAvailable":true');
  expect(sent[0]).toContain('"screenRequest"');
  expect(sent[0]).toContain("data:image/png");

  push({
    ...view,
    sequence: 4,
    screenRequest: undefined,
    preview: { id: 6, messages: [], screen: true },
  } as SessionView);
  expect(sent[1]).toContain('"screen":true');
  expect(sent[1]).not.toContain("data:image/png");
});

test("看屏授权文案以静态实体进面板，动态字形进入子集清单", () => {
  const html = panelHtml("n0nce", "window.arcUpdate=()=>{}");
  expect(html).toContain("&#20801;&#35768;&#30475;");
  expect(html).not.toContain("看屏");
  expect(html).toContain('id="screenAskTitle"');
  expect(html).toContain('nonce="n0nce"');

  for (const glyph of "看屏允许截屏发送屏幕截图未知尺寸") {
    expect(panelLabels).toContain(glyph);
  }
  expect(asciiScript("看屏×1")).toBe("\\u770b\\u5c4f\\u00d71");
});
