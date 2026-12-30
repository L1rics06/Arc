import { expect, test } from "bun:test";
import { fontIndex } from "../src/desktop/fonts";
import { aroundPill, constrain, contour, fitQuick, place } from "../src/desktop/layout";
import { modelFamily } from "../src/desktop/model-icon";
import { advance, advanceEntrance } from "../src/desktop/motion";
import { createTools } from "../src/desktop/tools";
import { screenshot } from "../src/plugins/screenshot";

test("截图过渡在首次绘制暂停后仍有中间帧，稳定刷新时按实际时间完成", () => {
  let elapsed = 0;
  for (const delta of [-2, 6, 10, 108]) {
    elapsed = advanceEntrance(elapsed, delta);
  }
  expect(elapsed).toBeCloseTo(16 + 1000 / 60);

  for (let i = 0; i < 8; i++) {
    elapsed = advanceEntrance(elapsed, 16);
  }
  expect(elapsed).toBe(160);
  expect(advanceEntrance(0, 8)).toBe(8);
});

test("胶囊停在工作区右下，快捷框按鼠标位置和缩放翻转", () => {
  const work = { x: 0, y: 0, width: 2560, height: 1380 };
  const size = { width: 398, height: 148 };
  expect(place(work, { width: 116, height: 40 }, undefined, 1.25)).toEqual({
    x: 2395,
    y: 1310,
    width: 145,
    height: 50,
  });
  expect(place(work, size, { x: 200, y: 100 })).toEqual({ x: 214, y: 114, ...size });

  const nearEdge = place(work, size, { x: 2550, y: 1370 }, 1.25);
  expect(nearEdge.x + nearEdge.width).toBeLessThan(2550);
  expect(nearEdge.y + nearEdge.height).toBeLessThan(1370);
  expect(nearEdge.width).toBe(498);
});

test("负坐标副屏和小屏上展开确认不会超出工作区", () => {
  for (const scale of [1, 1.25, 1.5, 2]) {
    const work = { x: -1100, y: -220, width: 1100, height: 650 };
    for (const point of [
      { x: -1100, y: -220 },
      { x: -499, y: 100 },
      { x: -1, y: 429 },
    ]) {
      const frame = place(work, { width: 398, height: 428 }, point, scale);
      expect(frame.x).toBeGreaterThanOrEqual(work.x);
      expect(frame.y).toBeGreaterThanOrEqual(work.y);
      expect(frame.x + frame.width).toBeLessThanOrEqual(0);
      expect(frame.y + frame.height).toBeLessThanOrEqual(430);
    }
  }
});

test("桌面工具拒绝未知权限、非用户触发和不兼容协议", async () => {
  const tools = createTools(() => {});
  const sample = screenshot(async () => undefined);
  try {
    for (const invalid of [
      { apiVersion: 2 },
      { id: "../bad" },
      { permission: "screen.watch" },
      { trigger: "model" },
      { output: "file" },
      { version: 0 },
    ]) {
      expect(() => tools.enable({ ...sample, ...invalid } as typeof sample)).toThrow();
    }
    expect(tools.list()).toBeEmpty();
  } finally {
    await tools.close();
  }
});

const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test("截图工具等待用户确认，取消不回填，确认只附上一张选区图", async () => {
  const tools = createTools(() => {});
  let finish!: (image?: Uint8Array) => void;
  const tool = screenshot(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  try {
    tools.enable(tool);
    await Bun.sleep(0);
    const signal = new AbortController().signal;

    const cancelled = tools.run(tool.id, signal);
    finish();
    expect(await cancelled).toBeUndefined();

    const confirmed = tools.run(tool.id, signal);
    expect(await tools.run(tool.id, signal)).toBeUndefined();
    finish(Buffer.from(pixel, "base64"));
    expect(await confirmed).toBe("data:image/png;base64," + pixel);
  } finally {
    await tools.close();
  }
});

test("宿主丢弃链接、残缺 PNG 和超出像素限制的截图", async () => {
  const tools = createTools(() => {});
  const large = Buffer.from(pixel, "base64");
  large.writeUInt32BE(12_000_001, 16);
  try {
    for (const bad of [Buffer.from("https://example.invalid"), large.subarray(0, -1), large]) {
      tools.enable(screenshot(async () => bad));
      await Bun.sleep(0);
      await expect(tools.run("capture", new AbortController().signal)).rejects.toThrow("截图");
      await tools.disable("capture");
    }
  } finally {
    await tools.close();
  }
});

test("截图工具可以独立装卸，卸载后迟到结果不会回填同名新工具", async () => {
  const tools = createTools(() => {});
  const late = Promise.withResolvers<Uint8Array>();
  let active: AbortSignal | undefined;
  const tool = screenshot(async (signal) => {
    active = signal;
    return late.promise;
  });
  try {
    tools.enable(tool);
    tools.enable(tool);
    await Bun.sleep(0);
    expect(tools.list()).toEqual([{ id: "capture", label: "截图", icon: "crop" }]);

    const signal = new AbortController().signal;
    const request = tools.run(tool.id, signal);
    expect(await tools.run(tool.id, signal)).toBeUndefined();
    await tools.disable(tool.id);
    expect(active?.aborted).toBe(true);
    expect(tools.list()).toBeEmpty();
    expect(await tools.run(tool.id, signal)).toBeUndefined();

    tools.enable(screenshot(async () => Buffer.from(pixel, "base64")));
    await Bun.sleep(0);
    late.resolve(Buffer.from("stale"));
    expect(await request).toBeUndefined();
    expect(await tools.run(tool.id, signal)).toBe("data:image/png;base64," + pixel);
  } finally {
    await tools.close();
  }
  expect(tools.list()).toBeEmpty();
});

test("展开、反向和收起沿用同一个物理锚点，点击区域始终落在窗口内", () => {
  const work = { x: 0, y: 0, width: 2560, height: 1380 };
  const pill = place(work, { width: 116, height: 40 }, undefined, 1.25);
  const frame = place(work, { width: 458, height: 576 }, undefined, 1.25);

  const start = contour(frame, pill, "right bottom", false, pill.height);
  expect({
    x: frame.x + start.x,
    y: frame.y + start.y,
    width: start.width,
    height: start.height,
  }).toEqual(pill);

  let lastWidth = start.width;
  for (const h of [50, 100, 196, 353, 550, 720, 800]) {
    const shape = contour(frame, pill, "right bottom", false, h);
    expect(shape.x + shape.width).toBe(frame.width);
    expect(shape.y + shape.height).toBe(frame.height);
    expect(shape.width).toBeGreaterThanOrEqual(lastWidth);
    expect(shape.x).toBeGreaterThanOrEqual(0);
    expect(shape.y).toBeGreaterThanOrEqual(0);
    lastWidth = shape.width;
  }
});

test("快捷框加高时只沿打开方向延伸，靠近鼠标的一边不移动", () => {
  const frame = { x: -670, y: 100, width: 498, height: 535 };
  const pill = { width: 145, height: 50 };
  for (const origin of ["left top", "right bottom"]) {
    for (const height of [185, 233, 315, 535, 185]) {
      const shape = contour(frame, pill, origin, true, height);
      expect(shape.width).toBe(498);
      expect(shape.height).toBe(height);
      expect(shape.y).toBe(origin.endsWith("top") ? 0 : frame.height - height);
    }
  }
});

test("弹簧与刷新率无关，反向时保留速度并平稳停在原点", () => {
  const start = { position: 50, velocity: 0 };
  const moving = advance(start, 720, 0.1, 19);
  let fast = start;
  for (let i = 0; i < 12; i++) {
    fast = advance(fast, 720, 1 / 120, 19);
  }
  expect(fast.position).toBeCloseTo(moving.position, 6);
  expect(fast.velocity).toBeCloseTo(moving.velocity, 6);
  expect(advance(moving, 50, 0, 27)).toEqual(moving);

  let closing = advance(moving, 50, 1 / 240, 27);
  expect(closing.velocity).toBeGreaterThan(0);
  for (let i = 0; i < 60; i++) {
    closing = advance(closing, 50, 1 / 60, 27);
    expect(closing.position).toBeGreaterThanOrEqual(50);
  }
  expect(closing).toEqual(start);
});

test("中英文字体按窗口装入，重复输入不重发字库，也不把问题写入字体脚本", () => {
  const create = fontIndex("node_modules/@fontsource-variable/noto-sans-sc");
  const sent: string[] = [];
  const load = create((script) => sent.push(script));
  load("Arc 截图提问");
  const first = sent.length;
  expect(first).toBeGreaterThan(1);
  for (const script of sent) {
    expect(script).toContain("Noto Sans SC");
    expect(script).toContain("data:font/woff2;base64,");
    expect(script).not.toContain("截图提问");
  }

  load("Arc 截图提问");
  expect(sent).toHaveLength(first);
  create((script) => sent.push(script))("Arc 截图提问");
  expect(sent).toHaveLength(2 * first);
});

test("拖动到负坐标屏幕和边角后，展开及还原使用同一胶囊位置", () => {
  const work = { x: -1536, y: -220, width: 1536, height: 960 };
  for (const scale of [1, 1.25, 1.5, 2]) {
    const base = place(work, { width: 116, height: 40 }, undefined, scale);
    const full = place(work, { width: 458, height: 576 }, undefined, scale);
    for (const point of [
      { x: -1800, y: -390 },
      { x: -24, y: -100 },
      { x: -1220, y: 320 },
      { x: -820, y: 810 },
    ]) {
      const pill = constrain(work, { ...base, ...point });
      const frame = aroundPill(work, full, pill);
      const anchor = { ...pill, offset: { x: pill.x - frame.x, y: pill.y - frame.y } };
      const start = contour(frame, anchor, "right bottom", false, pill.height);
      expect({ x: frame.x + start.x, y: frame.y + start.y }).toEqual({ x: pill.x, y: pill.y });
      expect(frame).toEqual(constrain(work, frame));
      for (const height of [pill.height, frame.height / 2, frame.height]) {
        const box = contour(frame, anchor, "right bottom", false, height);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(frame.width);
        expect(box.y + box.height).toBeLessThanOrEqual(frame.height);
      }
    }
  }
});

test("快捷框从上边拖到底边再拖回来，切换展开方向时保留输入区的位置", () => {
  const work = { x: -1200, y: -200, width: 1200, height: 900 };
  const frame = { x: -560, y: 552, width: 398, height: 428 };
  const pill = { width: 116, height: 40 };
  const visible = { ...frame, height: 148 };

  const bottom = fitQuick(work, frame, visible, "left top");
  expect(bottom.origin).toBe("left bottom");
  expect(bottom.frame).toEqual(constrain(work, bottom.frame));
  const box = contour(bottom.frame, pill, bottom.origin, true, visible.height);
  expect(bottom.frame.y + box.y).toBe(visible.y);

  const top = fitQuick(
    work,
    { ...frame, y: work.y - box.y },
    { ...visible, y: work.y },
    bottom.origin,
  );
  expect(top.origin).toBe("left top");
  expect(top.frame.y).toBe(work.y);
  expect(fitQuick(work, top.frame, { ...visible, y: work.y }, top.origin)).toEqual(top);
});

test("本地型号标志识别网关前缀、版本和未知型号，服务地址不参与匹配", () => {
  const cases = {
    "deepseek-flash": "deepseek",
    "DEEPSEEK-V4-PRO": "deepseek",
    "deepseek-ai/DeepSeek-R1-Distill-Qwen-32B": "deepseek",
    "glm-5.3-flash": "glm",
    "z-ai/glm-4.6": "glm",
    "openai/gpt-5": "openai",
    "o3-mini": "openai",
    "anthropic/claude-sonnet-4": "claude",
    "google/gemini-3-pro": "gemini",
    "moonshot-v1": "kimi",
    "Qwen3-32b": "qwen",
    "x-ai/grok-4": "grok",
    "meta-llama/Llama-3.2": "llama",
  } as const;
  for (const [model, family] of Object.entries(cases)) {
    expect(modelFamily(model)).toBe(family);
  }
  expect(modelFamily("自定义 · https://deepseek.example")).toBeUndefined();
  expect(modelFamily("尚未配置模型")).toBeUndefined();
});
