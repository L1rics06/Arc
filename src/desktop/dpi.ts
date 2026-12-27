import { dlopen } from "bun:ffi";

// Electrobun 在另一个线程创建窗口，必须在托盘和第一个 HWND 之前设置整个进程。
// Windows x64 的 DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 是伪句柄 -4。
const user = dlopen("user32.dll", {
  SetProcessDpiAwarenessContext: { args: ["i64"], returns: "i32" },
});
user.symbols.SetProcessDpiAwarenessContext(-4n);
