import { expect, test } from "bun:test";
import {
  createHotkey,
  defaultCaptureShortcut,
  defaultShortcut,
  desktopShortcuts,
  heldModifiers,
  isModifierKey,
  normalizeAccelerator,
  pressedKey,
  shortcutKeys,
} from "../src/desktop/shortcut";

const release = {
  key: "",
  code: "",
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
};

test("各种写法收敛为同一规范形式，默认组合键保持不变", () => {
  expect(defaultShortcut).toBe("Control+Alt+F9");
  expect(normalizeAccelerator(defaultShortcut)).toBe(defaultShortcut);
  expect(normalizeAccelerator("ctrl+alt+f9")).toBe(defaultShortcut);
  expect(normalizeAccelerator("Alt + Control + Shift + K")).toBe("Control+Alt+Shift+K");
  expect(normalizeAccelerator("Win+Space")).toBe("Super+Space");
  expect(normalizeAccelerator("super+digit")).toBeUndefined();
  expect(normalizeAccelerator("CommandOrControl+5")).toBe("Control+5");
  expect(shortcutKeys(defaultShortcut)).toEqual(["Ctrl", "Alt", "F9"]);
  expect(shortcutKeys("Control+Super+Space")).toEqual(["Ctrl", "Win", "Space"]);
});

test("缺少 Ctrl、Alt 或 Win，以及未知、重复的修饰键和不支持的按键都被拒绝", () => {
  for (const value of [
    "F9",
    "Shift+A",
    "Shift+Shift+A",
    "Foo+F9",
    "ctrl+unknown+K",
    "Control+Ctrl+K",
    "Control+Control+K",
    "Control++",
    "Control+",
    "Control+ArrowDown",
    "Control+F0",
    "Control+F25",
    "Control+Plus",
    "Control+ab",
    "",
    42,
    null,
    "Control+K".repeat(8),
  ]) {
    expect(normalizeAccelerator(value)).toBeUndefined();
  }
});

test("按键事件取主键：输入法与 Shift 数字回退到物理键位，修饰键本身不算主键", () => {
  expect(pressedKey({ ...release, key: "K", code: "KeyK", ctrlKey: true })).toBe("k");
  expect(pressedKey({ ...release, key: "F9", code: "F9" })).toBe("f9");
  expect(pressedKey({ ...release, key: "F12", code: "F12" })).toBe("f12");
  expect(pressedKey({ ...release, key: " ", code: "Space" })).toBe("space");
  expect(pressedKey({ ...release, key: "%", code: "Digit5", shiftKey: true })).toBe("5");
  expect(pressedKey({ ...release, key: "Process", code: "KeyK", ctrlKey: true })).toBe("k");
  expect(pressedKey({ ...release, key: "Unidentified", code: "F4" })).toBe("f4");
  expect(pressedKey({ ...release, key: "ArrowDown", code: "ArrowDown" })).toBeUndefined();
  expect(pressedKey({ ...release, key: "Process", code: "ControlLeft" })).toBeUndefined();

  for (const key of ["Control", "Alt", "Shift", "Meta", "AltGraph"]) {
    expect(pressedKey({ ...release, key, code: key + "Left" })).toBeUndefined();
  }
  for (const key of ["Control", "Alt", "Shift", "Meta", "OS", "ControlLeft", "ShiftRight"]) {
    expect(isModifierKey({ ...release, key, code: key })).toBe(true);
  }
  expect(isModifierKey({ ...release, key: "K", code: "KeyK" })).toBe(false);
  expect(
    heldModifiers({ ...release, key: "K", code: "KeyK", ctrlKey: true, metaKey: true }),
  ).toEqual(["Ctrl", "Win"]);
  expect(heldModifiers({ ...release, key: "K", code: "KeyK" })).toEqual([]);
});

test("切换快捷键先注册后释放，注册失败时原组合继续生效", () => {
  const registered = new Map<string, () => void>();
  const log: string[] = [];
  const registry = {
    register(accelerator: string, handler: () => void) {
      // 模拟 Alt+Tab 之类的组合已被系统占用。
      if (accelerator === "Control+Alt+Tab") {
        return false;
      }
      registered.set(accelerator, handler);
      log.push("+" + accelerator);
      return true;
    },
    unregister(accelerator: string) {
      log.push("-" + accelerator);
      return registered.delete(accelerator);
    },
  };
  const hotkey = createHotkey(registry, () => {});

  expect(hotkey.current()).toBeUndefined();
  expect(hotkey.change(defaultShortcut)).toBe(true);
  expect(hotkey.change(defaultShortcut)).toBe(true);
  expect(log).toEqual(["+" + defaultShortcut]);

  expect(hotkey.change("Control+Alt+Tab")).toBe(false);
  expect(hotkey.current()).toBe(defaultShortcut);
  expect([...registered.keys()]).toEqual([defaultShortcut]);

  expect(hotkey.change("Alt+K")).toBe(true);
  expect(hotkey.current()).toBe("Alt+K");
  expect(log).toEqual(["+" + defaultShortcut, "+Alt+K", "-" + defaultShortcut]);
  expect([...registered.keys()]).toEqual(["Alt+K"]);

  hotkey.release();
  hotkey.release();
  expect(registered.size).toBe(0);
  expect(hotkey.current()).toBeUndefined();
});

test("截图插件独立占用快捷键，冲突、卸载和迟到消息不影响唤起键", () => {
  const registered = new Map<string, () => void>();
  const calls: string[] = [];
  const shortcuts = desktopShortcuts(
    {
      register(key, handler) {
        if (key === "Alt+T") {
          return false;
        }
        registered.set(key, handler);
        return true;
      },
      unregister: (key) => registered.delete(key),
    },
    () => calls.push("open"),
    () => calls.push("capture"),
    {},
  );

  shortcuts.start();
  expect([...registered.keys()]).toEqual([defaultShortcut]);
  shortcuts.setCapture(true);
  const first = registered.get(defaultCaptureShortcut)!;
  first();
  expect(shortcuts.change("shortcut", "alt+ctrl+s")).toBe(false);
  expect(shortcuts.change("captureShortcut", defaultShortcut)).toBe(false);
  expect(shortcuts.change("captureShortcut", "alt+t")).toBe(false);
  expect(shortcuts.keys.captureShortcut).toBe(defaultCaptureShortcut);

  expect(shortcuts.change("captureShortcut", "alt+z")).toBe(true);
  first();
  const old = registered.get("Alt+Z")!;
  shortcuts.setCapture(false);
  old();
  registered.get(defaultShortcut)!();
  expect([...registered.keys()]).toEqual([defaultShortcut]);
  expect(calls).toEqual(["capture", "open"]);

  shortcuts.setCapture(true);
  old();
  registered.get("Alt+Z")!();
  shortcuts.release();
  expect(calls).toEqual(["capture", "open", "capture"]);
  expect(registered.size).toBe(0);
});
