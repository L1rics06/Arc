/** 唤起快捷框的默认组合键，与 README、托盘说明和空状态提示一致。 */
export const defaultShortcut = "Control+Alt+F9";
export const defaultCaptureShortcut = "Control+Alt+S";

// Electrobun 的解析器会静默丢掉认不出的修饰键，Foo+F9 会变成裸 F9 并抢走所有应用的按键。
// 所以只接受下表里的写法，并在宿主收敛成唯一的规范形式后再交给 RegisterHotKey。
const modifiers = new Map<string, "Control" | "Alt" | "Shift" | "Super">([
  ["control", "Control"],
  ["ctrl", "Control"],
  ["command", "Control"],
  ["cmd", "Control"],
  ["commandorcontrol", "Control"],
  ["cmdorctrl", "Control"],
  ["alt", "Alt"],
  ["option", "Alt"],
  ["shift", "Shift"],
  ["super", "Super"],
  ["meta", "Super"],
  ["win", "Super"],
]);
const order = ["Control", "Alt", "Shift", "Super"] as const;
const display = new Map<string, string>([
  ["Control", "Ctrl"],
  ["Alt", "Alt"],
  ["Shift", "Shift"],
  ["Super", "Win"],
]);

/** 把任意写法的组合键收敛成规范形式。字母、数字、F1～F24 与空格可用，且至少带 Ctrl、Alt 或 Win 之一。 */
export function normalizeAccelerator(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 64 || !value.includes("+")) {
    return undefined;
  }

  const parts = value.split("+");
  const key = parts.pop()!.trim().toLowerCase();
  if (!/^(?:[a-z]|[0-9]|f(?:[1-9]|1\d|2[0-4])|space)$/.test(key)) {
    return undefined;
  }

  const held: string[] = [];
  for (const part of parts) {
    const modifier = modifiers.get(part.trim().toLowerCase());
    // 重复的修饰键多半是误录，拒绝而不是去重。
    if (!modifier || held.includes(modifier)) {
      return undefined;
    }
    held.push(modifier);
  }
  // 只靠 Shift 或不带修饰键的组合会在日常打字时触发，不作为全局快捷键。
  if (!held.some((item) => item !== "Shift")) {
    return undefined;
  }
  const main = key === "space" ? "Space" : key.toUpperCase();
  return [...order.filter((item) => held.includes(item)), main].join("+");
}

/** 规范组合键的展示名称，按 Ctrl、Alt、Shift、Win 的固定顺序排列。 */
export function shortcutKeys(accelerator: string) {
  return accelerator.split("+").map((part) => display.get(part) ?? part);
}

export type PressedKey = {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
};

/** 录制时按下的修饰键名称，与 shortcutKeys 的顺序一致。 */
export function heldModifiers(event: PressedKey) {
  return [
    event.ctrlKey && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    event.metaKey && "Win",
  ].filter((item): item is string => !!item);
}

/** 这一刻只按了修饰键本身。 */
export function isModifierKey(event: PressedKey) {
  return /^(?:Control|Alt|Shift|Meta|OS)(?:Left|Right)?$/.test(event.key);
}

/**
 * 从按键事件取主键名称。输入法接管时 key 可能是 Process，这时改用物理键位；
 * Shift 加数字在部分布局下得到符号，同样回退到键位。
 */
export function pressedKey(event: PressedKey) {
  const key = event.key.toLowerCase();
  if (/^[a-z0-9]$/.test(key) || /^f(?:[1-9]|1\d|2[0-4])$/.test(key)) {
    return key;
  }
  if (key === " " || key === "spacebar") {
    return "space";
  }

  const code = /^(?:Key([A-Z])|Digit([0-9])|F([1-9]|1\d|2[0-4])|Space)$/.exec(event.code);
  if (!code) {
    return undefined;
  }
  if (code[1]) {
    return code[1].toLowerCase();
  }
  if (code[2]) {
    return code[2];
  }
  return code[3] ? "f" + code[3] : "space";
}

type Registry = {
  register(accelerator: string, handler: () => void): boolean;
  unregister(accelerator: string): boolean;
};

/** 只持有一组生效的组合键。先注册新的再释放旧的，注册失败时原快捷键继续可用。 */
export function createHotkey(registry: Registry, handler: () => void) {
  let current: string | undefined;
  let generation = 0;

  function change(next: string) {
    if (next === current) {
      return true;
    }
    const nextGeneration = generation + 1;
    if (
      !registry.register(next, () => {
        if (current === next && generation === nextGeneration) {
          handler();
        }
      })
    ) {
      return false;
    }
    const previous = current;
    generation = nextGeneration;
    current = next;
    if (previous !== undefined) {
      registry.unregister(previous);
    }
    return true;
  }

  function release() {
    if (current !== undefined) {
      const previous = current;
      current = undefined;
      registry.unregister(previous);
    }
  }

  return { change, release, current: () => current };
}

/** 只有截图插件激活时才占用截图键。两种入口互斥，注册失败可在设置中重试。 */
export function desktopShortcuts(
  registry: Registry,
  open: () => void,
  capture: () => void,
  saved: { shortcut?: string; captureShortcut?: string },
) {
  const bindings = {
    shortcut: createHotkey(registry, open),
    captureShortcut: createHotkey(registry, capture),
  };
  const keys = {
    shortcut: saved.shortcut ?? defaultShortcut,
    captureShortcut: saved.captureShortcut ?? defaultCaptureShortcut,
  };
  let enabled = false;

  function change(id: keyof typeof keys, value: unknown) {
    const next = normalizeAccelerator(value);
    if (!next || next === keys[id === "shortcut" ? "captureShortcut" : "shortcut"]) {
      return false;
    }
    if (id === "captureShortcut" && !enabled) {
      return false;
    }
    if (!bindings[id].change(next)) {
      return false;
    }
    keys[id] = next;
    return true;
  }

  function setCapture(active: boolean) {
    enabled = active;
    if (active) {
      change("captureShortcut", keys.captureShortcut);
    } else {
      bindings.captureShortcut.release();
    }
  }

  return {
    keys,
    change,
    setCapture,
    start: () => bindings.shortcut.change(keys.shortcut),
    active: (id: keyof typeof keys) => !!bindings[id].current(),
    release() {
      setCapture(false);
      bindings.shortcut.release();
    },
  };
}
