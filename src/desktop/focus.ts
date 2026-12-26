import { dlopen, ptr, type Pointer } from "bun:ffi";

// Electrobun 1.18.1 Windows x64 的 BrowserWindow.ptr 为 HWND。
// 仅操作本进程的前台面板，WebView2 容器负责将焦点继续传给浏览器。
const user = dlopen("user32.dll", {
  GetForegroundWindow: { args: [], returns: "ptr" },
  IsWindowVisible: { args: ["ptr"], returns: "i32" },
  FindWindowExW: { args: ["ptr","ptr","ptr","ptr"], returns: "ptr" },
  GetWindowThreadProcessId: { args: ["ptr","ptr"], returns: "u32" },
  AttachThreadInput: { args: ["u32","u32","i32"], returns: "i32" },
  SetFocus: { args: ["ptr"], returns: "ptr" },
  IsChild: { args: ["ptr","ptr"], returns: "i32" },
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

export function focusView(root: Pointer) {
  if (user.GetForegroundWindow() !== root) return false;
  const frame = child(root, "Static");
  const view = frame && child(frame, "Chrome_WidgetWin_0");
  const gui = ownerThread(root);
  if (!view || !gui || ownerThread(view) !== gui || !user.IsWindowVisible(view)) return false;
  const worker = kernel.GetCurrentThreadId();
  if (worker !== gui && !user.AttachThreadInput(worker, gui, 1)) return false;
  try {
    if (user.GetForegroundWindow() !== root || !user.IsChild(root, view)) return false;
    user.SetFocus(view);
  } finally {
    if (worker !== gui) user.AttachThreadInput(worker, gui, 0);
  }
  return true;
}
