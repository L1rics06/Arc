import { join } from "node:path";
import { ChatError } from "../chat/contracts";
import script from "./selection.ps1" with { type: "text" };

/** 只接收本次选区的 PNG。取消、超时或宿主退出时停止独立选区窗口。 */
export async function capture(signal: AbortSignal): Promise<Uint8Array | undefined> {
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
      "-Command",
      // 内置脚本从专用输入管道读取，避免长命令行限制。这里不接受面板或模型提供的脚本。
      "$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8); & ([ScriptBlock]::Create($reader.ReadToEnd()))",
    ],
    {
      stdin: Buffer.from(script, "utf8"),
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
  const timeout = setTimeout(stop, 5 * 60_000);
  signal.addEventListener("abort", stop, { once: true });

  try {
    const [bytes, code] = await Promise.all([new Response(child.stdout).bytes(), child.exited]);
    signal.throwIfAborted();
    if (code !== 0) {
      throw new ChatError("截图失败或选择超时，请重试。");
    }
    return bytes.length ? bytes : undefined;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", stop);
  }
}
