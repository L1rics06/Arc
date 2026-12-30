import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openObservations } from "../src/data/observations";
import { createDisplay } from "../src/desktop/display";
import { createObservationController } from "../src/desktop/observation-controller";
import { pluginSettings } from "../src/desktop/plugin-settings";
import { type Preferences, preferenceStore, switches } from "../src/desktop/settings";
import { createTools } from "../src/desktop/tools";
import { classic, reading } from "../src/plugins/display";
import { screenOnce } from "../src/plugins/screen-once";
import { screenshot } from "../src/plugins/screenshot";
import { createScreenRuntime } from "../src/runtime/screen";

/** 使用真实开关和生命周期，所有屏幕读取均替换为计数器。 */
function fixture(preferences: Preferences = { switches: {} }) {
  let captures = 0;
  const capture = async () => {
    captures++;
    return undefined;
  };
  const tools = createTools(() => {});
  const screen = createScreenRuntime(() => {});
  const observation = createObservationController(() => {}, {
    open: () => openObservations(":memory:"),
    capture,
    verify: async () => false,
  });
  const display = createDisplay([classic, reading], preferences.display);
  const plugins = pluginSettings(
    tools,
    screenshot(capture),
    screen,
    screenOnce(capture),
    observation,
    display,
  );
  const options = switches(plugins.entries);
  plugins.restore(preferences.switches);

  return {
    options,
    display,
    tools,
    screen,
    observation,
    captures: () => captures,
    close: () => Promise.all([tools.close(), screen.close(), observation.close(), display.close()]),
  };
}

test("插件开关独立保存，重启恢复可用性，不启动观察或恢复必选槽位的关闭状态", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-plugins-"));
  const store = preferenceStore(join(dir, "settings.json"));
  const app = fixture();
  try {
    const { options, display } = app;
    expect(options.list().map((item) => [item.id, item.enabled])).toEqual([
      ["capture", true],
      ["screen.once", true],
      ["screen.observe", false],
      ["display", true],
    ]);
    expect(options.list().every((item) => item.group === "plugins")).toBe(true);
    expect(options.list().at(-1)).toMatchObject({ required: true, label: "外观 · 夜幕" });
    expect(await options.change("display", false)).toBe(false);
    expect(await display.select("paper")).toBe(true);
    expect(options.list().at(-1)?.label).toBe("外观 · 纸页");

    await options.change("capture", false);
    await options.change("screen.observe", true);
    expect(app.screen.enabled()).toBe(true);
    expect(app.observation.active()).toBe(false);
    expect(app.captures()).toBe(0);
    expect(
      store.save(undefined, options.list(), undefined, undefined, undefined, display.id()),
    ).toBe(true);
    const saved = store.read();
    expect(saved.switches).toEqual({ capture: false, "screen.once": true, "screen.observe": true });
    saved.switches.display = false;
    const restored = fixture(saved);
    try {
      await Bun.sleep(0);
      expect(restored.tools.list()).toBeEmpty();
      expect(restored.observation.snapshot(false)).toMatchObject({ enabled: true, active: false });
      expect(restored.captures()).toBe(0);
      expect(restored.options.list().at(-1)).toMatchObject({ enabled: true, label: "外观 · 纸页" });
      expect(await restored.options.change("display", false)).toBe(false);

      await restored.options.change("screen.once", false);
      expect(restored.observation.enabled()).toBe(true);
      await restored.options.change("screen.observe", false);
      expect(restored.observation.enabled()).toBe(false);
      expect(restored.screen.enabled()).toBe(false);
    } finally {
      await restored.close();
    }
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
