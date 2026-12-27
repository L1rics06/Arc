import { expect, test } from "bun:test";
import { place } from "../src/desktop/layout";
import { createTools } from "../src/desktop/tools";
import { screenshot } from "../src/plugins/screenshot";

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

test("截图工具可以独立装卸，卸载后迟到结果不会回填同名新工具", async () => {
  const tools = createTools(() => {});
  const late = Promise.withResolvers<string>();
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
    await tools.disable(tool.id);
    expect(active?.aborted).toBe(true);
    expect(tools.list()).toBeEmpty();
    expect(await tools.run(tool.id, signal)).toBeUndefined();

    tools.enable(screenshot(async () => "new"));
    await Bun.sleep(0);
    late.resolve("stale");
    expect(await request).toBeUndefined();
    expect(await tools.run(tool.id, signal)).toBe("new");
  } finally {
    await tools.close();
  }
  expect(tools.list()).toBeEmpty();
});
