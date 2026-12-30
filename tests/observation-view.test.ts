import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import type { ObservationView } from "../src/desktop/observation-controller";
import type { ObservationPanel } from "../src/desktop/observation-view";

const view: ObservationView = {
  enabled: true,
  active: false,
  available: true,
  revision: 7,
  target: "模型 A",
  minutes: 5,
  items: [],
  note: "",
};

/** 只模拟观察表单用到的控件事件，不打开窗口或访问本机数据。 */
class Control extends EventTarget {
  id = "";
  type = "";
  textContent = "";
  value = "";
  checked = false;
  disabled = false;
  hidden = false;
  style = {};
  dataset: Record<string, string> = {};
  onclick?: () => void;
  append() {}
  setAttribute() {}
  replaceChildren() {}
}

/** 隔离 WebView 的 document 和消息桥，使用真实视图代码检查启动消息。 */
async function fixture() {
  const build = await Bun.build({
    entrypoints: [import.meta.resolveSync("../src/desktop/observation-view.ts")],
    target: "browser",
    format: "cjs",
  });
  const controls: Control[] = [];
  const sent: unknown[] = [];
  const module = { exports: {} as { createObservationPanel(open: () => void): ObservationPanel } };
  runInNewContext(await build.outputs[0]!.text(), {
    module,
    document: {
      currentScript: { nonce: "test" },
      createTextNode: (text: string) => text,
      createElement() {
        const element = new Control();
        controls.push(element);
        return element;
      },
    },
    window: {
      __electrobunEventBridge: {
        postMessage(message: string) {
          sent.push(JSON.parse(JSON.parse(message).payload.detail).value);
        },
      },
    },
  });

  const panel = module.exports.createObservationPanel(() => sent.push("plugins"));
  const check = controls.find((element) => element.type === "checkbox")!;
  const start = controls.find((element) => element.textContent === "同意并开始")!;
  const minute = controls.find((element) => element.dataset.minutes === "1")!;
  panel.update(view);
  expect(check.disabled).toBe(false);

  function agree() {
    check.checked = true;
    check.dispatchEvent(new Event("change"));
    expect(start.disabled).toBe(false);
  }
  return { panel, check, start, minute, agree, sent, controls };
}

test("表单只有间隔与同意，不再要求进程名；未同意时不能开始", async () => {
  const { panel, start, sent, controls } = await fixture();
  expect(controls.some((element) => element.id === "observation-app")).toBe(false);
  start.onclick!();
  expect(sent).toBeEmpty();
  panel.reset();
});

test("停用窥屏清除同意，只提供跳转到插件开关的入口", async () => {
  const { panel, start, check, agree, sent, controls } = await fixture();
  const plugins = controls.find((item) => item.textContent === "插件开关")!;
  expect(plugins.hidden).toBe(true);
  agree();

  panel.update({ ...view, enabled: false, available: false });
  expect(check.checked).toBe(false);
  expect(check.disabled).toBe(true);
  expect(plugins.hidden).toBe(false);
  plugins.onclick!();

  panel.update(view);
  start.onclick!();
  expect(sent).toEqual(["plugins"]);
});

test("模型、修订、可用性或运行状态变化后旧的同意无效，普通刷新保留勾选", async () => {
  const { panel, check, start, agree, sent } = await fixture();
  for (const update of [
    { target: "模型 B" },
    { revision: 8 },
    { available: false },
    { active: true, minutes: 15 },
  ]) {
    agree();
    panel.update({ ...view, note: "刷新" });
    expect(check.checked).toBe(true);

    panel.update({ ...view, ...update });
    panel.update(view);
    expect(check.checked).toBe(false);
    expect(start.disabled).toBe(true);
    start.onclick!();
  }

  agree();
  panel.reset();
  panel.update(view);
  expect(check.checked).toBe(false);
  expect(start.disabled).toBe(true);
  expect(sent).toBeEmpty();
});

test("打开正在观察的页面时展示宿主实际间隔，停止后可复用范围但须重新同意", async () => {
  const { panel, check, start, agree, sent, controls } = await fixture();
  panel.reset();
  panel.update({ ...view, active: true, minutes: 15, note: "本次分析完成。" });
  const status = controls.find((element) =>
    element.textContent.startsWith("每 15 分钟观察一次桌面"),
  )!;
  expect(status.textContent).toBe("每 15 分钟观察一次桌面 · 本次分析完成。");
  expect(check.disabled).toBe(true);

  panel.update({ ...view, revision: 8 });
  expect(check.checked).toBe(false);
  expect(start.disabled).toBe(true);

  agree();
  start.onclick!();
  expect(sent[0]).toEqual({
    kind: "observation",
    revision: 8,
    op: "start",
    minutes: 15,
    target: "模型 A",
  });
});

test("间隔变化需要重新同意，提交时复查范围且同一勾选只可消费一次", async () => {
  const { panel, check, start, minute, agree, sent } = await fixture();
  agree();
  minute.onclick!();
  expect(check.checked).toBe(false);

  agree();
  start.onclick!();
  start.onclick!();
  expect(sent).toEqual([
    { kind: "observation", revision: 7, op: "start", minutes: 1, target: view.target },
  ]);

  // 宿主回传新修订后，旧勾选已经用掉，再次开始需要重新同意。
  panel.update({ ...view, revision: 8, active: true, minutes: 1 });
  panel.update({ ...view, revision: 9, active: false, minutes: 1, note: "已停止观察。" });
  start.onclick!();
  expect(sent).toHaveLength(1);
});

test("记录来源把桌面类别显示为桌面，早期按进程留下的记录保留原名", async () => {
  const { panel, controls } = await fixture();
  panel.update({
    ...view,
    items: [
      {
        id: 1,
        at: Date.now(),
        app: "desktop",
        category: "编程",
        topic: "窗口",
        summary: "查看文档",
      },
      {
        id: 2,
        at: Date.now(),
        app: "notepad",
        category: "编程",
        topic: "窗口",
        summary: "查看文档",
      },
    ],
  });
  const texts = controls
    .map((element) => element.textContent)
    .filter((text) => text.includes("来源"));
  expect(texts).toHaveLength(2);
  expect(texts[0]).toMatch(/^来源 桌面 · \d\d-\d\d \d\d:\d\d$/);
  expect(texts[1]).toMatch(/^来源 notepad · \d\d-\d\d \d\d:\d\d$/);
});
