import { dlopen, type Pointer, ptr } from "bun:ffi";

// Electrobun 1.18.1 Windows x64 的 BrowserWindow.ptr 为 HWND。
const user = dlopen("user32.dll", {
  GetForegroundWindow: { args: [], returns: "ptr" },
  SetForegroundWindow: { args: ["ptr"], returns: "i32" },
  IsWindowVisible: { args: ["ptr"], returns: "i32" },
  FindWindowExW: { args: ["ptr", "ptr", "ptr", "ptr"], returns: "ptr" },
  GetWindowThreadProcessId: { args: ["ptr", "ptr"], returns: "u32" },
  AttachThreadInput: { args: ["u32", "u32", "i32"], returns: "i32" },
  SetFocus: { args: ["ptr"], returns: "ptr" },
  IsChild: { args: ["ptr", "ptr"], returns: "i32" },
}).symbols;

const kernel = dlopen("kernel32.dll", {
  GetCurrentThreadId: { args: [], returns: "u32" },
}).symbols;

function child(parent: Pointer, name: string) {
  const text = Buffer.from(name + "\0", "utf16le");
  return user.FindWindowExW(parent, null, ptr(text), null);
}

function ownerThread(hwnd: Pointer) {
  const pid = new Uint32Array(1);
  const tid = user.GetWindowThreadProcessId(hwnd, ptr(pid));
  return pid[0] === process.pid ? tid : 0;
}

/** 仅在用户完成截图时允许主动切到面板。其他调用只能交付已在前台的窗口。 */
export function focusView(root: Pointer, activate = false) {
  const foreground = user.GetForegroundWindow();
  if (!activate && foreground !== root) {
    return false;
  }

  // 面板重建后旧句柄会失效，每次都从当前窗口查找 WebView2 容器。
  const frame = child(root, "Static");
  const view = frame && child(frame, "Chrome_WidgetWin_0");
  const gui = ownerThread(root);
  if (!view || !gui || ownerThread(view) !== gui || !user.IsWindowVisible(view)) {
    return false;
  }

  // 跨线程交付焦点前要临时连接输入队列，退出前必须解除。
  const worker = kernel.GetCurrentThreadId();
  if (worker !== gui && !user.AttachThreadInput(worker, gui, 1)) {
    return false;
  }

  try {
    // 连接输入队列期间用户可能切换到其他窗口。
    if (user.GetForegroundWindow() !== foreground || !user.IsChild(root, view)) {
      return false;
    }
    // 先让输入队列记住 WebView，再切前台。否则首个按键可能被外层窗口吞掉。
    user.SetFocus(view);
    if (activate && user.GetForegroundWindow() !== root) {
      return !!user.SetForegroundWindow(root);
    }
  } finally {
    if (worker !== gui) {
      user.AttachThreadInput(worker, gui, 0);
    }
  }

  return true;
}
