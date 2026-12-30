import { join, resolve } from "node:path";
import { ChatError } from "../chat/contracts";
import desktop from "./observe-desktop.ps1" with { type: "text" };
import primary from "./primary.ps1" with { type: "text" };

type Observation = { mode: "probe" | "capture"; cover?: string };

/** 每轮独占一个受限环境的进程，选区程序和脚本只来自安装包。 */
function spawnCapture(body: string | null, observation?: Observation) {
  const exe = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  return Bun.spawn(
    body === null
      ? [resolve("../Resources/app/QuickSelection.exe")]
      : [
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
      stdin: body === null ? "ignore" : Buffer.from(body, "utf8"),
      stdout: "pipe",
      stderr: "ignore",
      // WPF 选区是无控制台的 GUI 程序，只有 PowerShell 需要隐藏控制台。
      windowsHide: body !== null,
      // 只传系统组件需要的环境和本次需要遮住的窗口句柄。句柄作为数据传输，不参与拼接脚本。
      env: {
        SystemRoot: process.env.SystemRoot,
        WINDIR: process.env.WINDIR,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        USERPROFILE: process.env.USERPROFILE,
        PATH: join(process.env.SystemRoot ?? "C:\\Windows", "System32"),
        ARC_PARENT_PID: String(process.pid),
        ...(observation
          ? { ARC_OBSERVE_COVER: observation.cover ?? "", ARC_OBSERVE_MODE: observation.mode }
          : {}),
      },
    },
  );
}

/** 单次采集和身份探测在子进程退出后读取完整结果。 */
async function runCapture(
  body: string | null,
  timeoutMs: number,
  failure: string,
  signal: AbortSignal,
  observation?: Observation,
): Promise<Uint8Array | undefined> {
  signal.throwIfAborted();
  const child = spawnCapture(body, observation);

  const stop = () => child.kill();
  let expired = false;
  const timeout = setTimeout(() => {
    expired = true;
    stop();
  }, timeoutMs);
  signal.addEventListener("abort", stop, { once: true });

  try {
    const [bytes, code] = await Promise.all([new Response(child.stdout).bytes(), child.exited]);
    signal.throwIfAborted();
    if (expired || code !== 0) {
      throw new ChatError(failure);
    }
    return bytes.length ? bytes : undefined;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", stop);
  }
}

/** 框选、标注和确认共用一次进程与同一份超时预算。取消时管道为空。 */
export function capture(signal: AbortSignal) {
  return runCapture(null, 5 * 60_000, "截图失败或选择超时，请重试。", signal);
}

/** 只截取主显示器一屏的 PNG。一次性进程由取消信号或 15 秒超时结束。 */
export async function capturePrimary(signal: AbortSignal): Promise<Uint8Array | undefined> {
  return runCapture(primary, 15_000, "主屏截图失败或超时，请重试。", signal);
}

/** 只读桌面状态，不采集像素，也不建立新的事件订阅。 */
export function probeDesktop(signal: AbortSignal) {
  return runCapture(desktop, 10_000, "桌面状态未知或读取超时。", signal, { mode: "probe" });
}

/** 只读取一帧，管道随后保持打开，直到前台切换、本轮结束或采样进程异常退出。 */
async function readFrame(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const size = Buffer.alloc(4);
  let received = 0;
  let body: Buffer | undefined;
  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      if (!received) {
        return;
      }
      throw new ChatError("桌面画面读取中断。");
    }

    let chunk = value;
    if (!body) {
      const n = Math.min(4 - received, chunk.length);
      size.set(chunk.subarray(0, n), received);
      received += n;
      if (received < 4) {
        continue;
      }
      const length = size.readUInt32LE();
      if (!length || length > 4 * 1024 * 1024 + 64) {
        throw new ChatError("桌面画面数据大小无效。");
      }
      body = Buffer.alloc(length);
      chunk = chunk.subarray(n);
    }

    body.set(chunk, received - 4);
    received += chunk.length;
    if (received === body.length + 4) {
      return body;
    }
  }
}

/** 采图后由同一进程监听桌面切换。调用方保证在每轮结束时取消 signal 从而释放订阅。 */
export async function watchDesktop(cover: readonly number[], signal: AbortSignal) {
  signal.throwIfAborted();
  // 只把正整数句柄交给脚本，文字、路径或负数不能进入采样进程的环境。
  const handles = cover.filter((handle) => Number.isSafeInteger(handle) && handle > 0).join(",");
  const child = spawnCapture(desktop, { mode: "capture", cover: handles });
  const invalidated = new AbortController();
  const stop = () => {
    invalidated.abort();
    if (child.exitCode === null) {
      child.kill();
    }
  };
  signal.addEventListener("abort", stop, { once: true });
  const timeout = setTimeout(stop, 10_000);
  const reader = child.stdout.getReader();
  const invalidate = () => {
    invalidated.abort();
    signal.removeEventListener("abort", stop);
  };
  void child.exited.then(invalidate, invalidate);

  try {
    const bytes = await readFrame(reader);
    signal.throwIfAborted();
    if (!bytes) {
      if ((await child.exited) !== 0) {
        throw new ChatError("桌面画面不可用或读取超时。");
      }
      reader.releaseLock();
      return;
    }

    // 画面之后任何消息或断管都是失效信号，不等 PowerShell 完全退出。
    const onChange = () => {
      invalidated.abort();
      reader.releaseLock();
    };
    void reader.read().then(onChange, onChange);
    return { bytes, invalidated: invalidated.signal };
  } catch (error) {
    stop();
    reader.releaseLock();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
