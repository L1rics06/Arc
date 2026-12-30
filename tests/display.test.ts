import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDisplay } from "../src/desktop/display";
import { preferenceStore } from "../src/desktop/settings";
import { classic, reading } from "../src/plugins/display";

test("显示插件只发布选项和配色，缺失时回退，拒绝重复或不完整的样式", async () => {
  expect(() => createDisplay([classic, classic])).toThrow();
  expect(() => createDisplay([{ ...classic, styles: { ...classic.styles, panel: "" } }])).toThrow();
  expect(() =>
    createDisplay([{ ...classic, preview: { ...classic.preview, ink: "url(test)" } }]),
  ).toThrow();
  const view = createDisplay([classic, reading], "missing");
  try {
    expect(view.id()).toBe("classic");
    expect(view.list()[0]).not.toHaveProperty("styles");
    expect(await view.select("other")).toBe(false);
  } finally {
    await view.close();
  }
});

test("多个窗口只接收当前样式，切换、重挂载和关闭均释放旧订阅", async () => {
  const view = createDisplay([classic, reading]);
  const updates: string[] = [];
  const remove = view.attach("panel", (js) => updates.push(js));
  view.attach("dock", (js) => updates.push(js));
  view.attach("settings", (js) => updates.push(js));
  await Bun.sleep(0);
  expect(updates).toHaveLength(3);
  expect(new Set(updates).size).toBe(3);
  remove();
  await view.select("paper");
  await view.select("paper");
  expect(updates).toHaveLength(5);

  const latest = updates.slice(-2);
  await Promise.all([
    view.select("classic"),
    view.select("paper"),
    view.select("classic"),
    view.select("paper"),
  ]);
  expect(view.id()).toBe("paper");
  expect(updates.slice(-2)).toEqual(latest);
  view.attach("panel", (js) => updates.push(js));
  expect(updates.at(-1)).not.toBe(updates[0]);

  await view.close();
  expect(await view.select("classic")).toBe(false);
  expect(() => view.attach("dock", () => {})).toThrow();
});

test("重开使用已选外观，偏好文件不接收样式脚本", async () => {
  const path = mkdtempSync(join(tmpdir(), "arc-display-"));
  const file = join(path, "prefs.json");
  try {
    expect(
      preferenceStore(file).save(undefined, [], undefined, undefined, undefined, "paper"),
    ).toBe(true);
    const view = createDisplay([classic, reading], preferenceStore(file).read().display);
    expect(view.id()).toBe("paper");
    await view.close();

    preferenceStore(file).save(undefined, [], undefined, undefined, undefined, "<style>");
    expect(preferenceStore(file).read().display).toBeUndefined();
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});
