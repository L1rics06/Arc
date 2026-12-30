import { dlopen, type Pointer } from "bun:ffi";
import { expect, test } from "bun:test";
import {
  extendedStyle,
  hideFromTaskbar,
  pinWithoutFocus,
  taskbarFlags,
} from "../src/desktop/taskbar";

// 用系统预注册的 STATIC 类建一个从不显示的顶层窗口，核对真实 Win32 样式位，不碰桌面上已有的窗口。
const user = dlopen("user32.dll", {
  CreateWindowExW: {
    args: ["u32", "ptr", "ptr", "u32", "i32", "i32", "i32", "i32", "ptr", "ptr", "ptr", "ptr"],
    returns: "ptr",
  },
  DestroyWindow: { args: ["ptr"], returns: "i32" },
  GetActiveWindow: { args: [], returns: "ptr" },
  SetWindowPos: {
    args: ["ptr", "i64", "i32", "i32", "i32", "i32", "u32"],
    returns: "i32",
  },
}).symbols;
const kernel = dlopen("kernel32.dll", {
  GetModuleHandleW: { args: ["ptr"], returns: "ptr" },
}).symbols;

function wide(text: string) {
  return Buffer.from(text + "\0", "utf16le");
}

test("工具窗口样式去掉任务栏标志并加入 TOOLWINDOW，重复调用结果不变", () => {
  // 准备：WS_POPUP | WS_EX_APPWINDOW，与 Electrobun 创建面板时的样式一致；不带 WS_VISIBLE。
  const WS_POPUP = 0x8000_0000;
  const hwnd = user.CreateWindowExW(
    taskbarFlags.appWindow,
    wide("STATIC"),
    wide(""),
    WS_POPUP,
    0,
    0,
    16,
    16,
    null,
    null,
    kernel.GetModuleHandleW(null),
    null,
  ) as Pointer;
  expect(hwnd).toBeTruthy();

  try {
    // 操作：记录初始样式，调用两次。
    const before = extendedStyle(hwnd);
    expect(before & taskbarFlags.appWindow).toBe(taskbarFlags.appWindow);
    hideFromTaskbar(hwnd);
    const after = extendedStyle(hwnd);
    hideFromTaskbar(hwnd);

    // 断言：APPWINDOW 被清除，TOOLWINDOW 被加入，窗口仍然存在且样式稳定。
    expect(after & taskbarFlags.appWindow).toBe(0);
    expect(after & taskbarFlags.toolWindow).toBe(taskbarFlags.toolWindow);
    expect(extendedStyle(hwnd)).toBe(after);
    // 其余样式位保持原样，只改了这两个标志。
    expect(after & ~(taskbarFlags.appWindow | taskbarFlags.toolWindow)).toBe(
      before & ~(taskbarFlags.appWindow | taskbarFlags.toolWindow),
    );

    // Windows 可能跳过已经排在最前的隐藏窗口。先放到底部，再核对置顶和活动窗口。
    const HWND_BOTTOM = 1n;
    const SWP_NOSIZE_NOMOVE_NOACTIVATE = 0x13;
    user.SetWindowPos(hwnd, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOSIZE_NOMOVE_NOACTIVATE);
    const active = user.GetActiveWindow();
    pinWithoutFocus(hwnd);
    expect(extendedStyle(hwnd) & 0x8).toBe(0x8);
    expect(user.GetActiveWindow()).toBe(active);
  } finally {
    user.DestroyWindow(hwnd);
  }
});
