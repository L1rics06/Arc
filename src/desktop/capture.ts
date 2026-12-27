import { join } from "node:path";
import { ChatError } from "../chat/contracts";
import script from "./selection.ps1" with { type: "text" };

/** 只接收本次选区的 PNG。取消、超时或宿主退出时停止独立选区窗口。 */
export async function capture(signal: AbortSignal): Promise<string | undefined> {
  signal.throwIfAborted();
  const exe = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const child = Bun.spawn(
    [
      exe,
      "-NoProfile",
      "-NonInteractive",
      "-STA",
      "-WindowStyle",
      "Hidden",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
      // 选区进程只需要系统组件，不继承宿主或开发工具的模型凭据。
      env: {
        SystemRoot: process.env.SystemRoot,
        WINDIR: process.env.WINDIR,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        USERPROFILE: process.env.USERPROFILE,
        PATH: join(process.env.SystemRoot ?? "C:\\Windows", "System32"),
      },
    },
  );

  const stop = () => child.kill();
  const timeout = setTimeout(stop, 90_000);
  signal.addEventListener("abort", stop, { once: true });

  try {
    const [bytes, code] = await Promise.all([new Response(child.stdout).bytes(), child.exited]);
    signal.throwIfAborted();
    if (code === 2) {
      throw new ChatError("选区过大，请缩小到 4 MB 以内。");
    }
    if (code !== 0) {
      throw new ChatError("截图失败或选择超时，请重试。");
    }
    if (!bytes.length) {
      return;
    }

    const png = Buffer.from(bytes);
    if (png.length > 4 * 1024 * 1024 || png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
      throw new ChatError("截图格式无效，请重新选择。");
    }
    return "data:image/png;base64," + png.toString("base64");
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", stop);
  }
}
