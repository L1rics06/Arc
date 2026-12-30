import { dlopen, type Pointer } from "bun:ffi";

// Electrobun 1.18.1 在 Windows 上给每个窗口都加上 WS_EX_APPWINDOW，styleMask 里的 UtilityWindow 只是空实现。
// 浮动的胶囊和面板各占一个任务栏按钮，展开和收起时按钮随之出现、消失。这里改为工具窗口，Arc 只保留托盘入口。
const GWL_EXSTYLE = -20;
const WS_EX_TOOLWINDOW = 0x80;
const WS_EX_APPWINDOW = 0x4_0000;
const SWP_NOSIZE = 0x1;
const SWP_NOMOVE = 0x2;
const SWP_NOZORDER = 0x4;
const SWP_NOACTIVATE = 0x1_0;
const SWP_FRAMECHANGED = 0x2_0;
const HWND_TOPMOST = -1n;

const user = dlopen("user32.dll", {
  GetWindowLongPtrW: { args: ["ptr", "i32"], returns: "i64" },
  SetWindowLongPtrW: { args: ["ptr", "i32", "i64"], returns: "i64" },
  SetWindowPos: {
    args: ["ptr", "i64", "i32", "i32", "i32", "i32", "u32"],
    returns: "i32",
  },
}).symbols;

/** 读取扩展样式，供调用方与测试核对，不改变窗口。 */
export function extendedStyle(hwnd: Pointer) {
  return Number(user.GetWindowLongPtrW(hwnd, GWL_EXSTYLE));
}

/** 让窗口不占任务栏按钮，也不进入 Alt + Tab。须在首次显示前调用，之后的显示与隐藏不再影响任务栏。 */
export function hideFromTaskbar(hwnd: Pointer) {
  const style = user.GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
  user.SetWindowLongPtrW(
    hwnd,
    GWL_EXSTYLE,
    (style | BigInt(WS_EX_TOOLWINDOW)) & ~BigInt(WS_EX_APPWINDOW),
  );
  user.SetWindowPos(
    hwnd,
    0n,
    0,
    0,
    0,
    0,
    SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
  );
}

/** Electrobun 的 setAlwaysOnTop 会激活胶囊。恢复置顶时只改层级，避免截走原应用的键盘输入。 */
export function pinWithoutFocus(hwnd: Pointer) {
  user.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
}

export const taskbarFlags = { toolWindow: WS_EX_TOOLWINDOW, appWindow: WS_EX_APPWINDOW };
