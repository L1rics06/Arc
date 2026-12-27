/** 单个 SSE 事件的大小上限：1MiB */
const MAX_EVENT = 1024 * 1024;

/**
 * 增量解析 SSE 字节流并逐事件产出 data 载荷，多行 data 以 \n 连接，
 * 容忍跨块 UTF-8 字符与 CR/LF/CRLF 分隔符被网络分片拆分的情况。
 */
export async function* streamEvents(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = "";
  let data: string[] = [];
  let size = 0;
  let streaming = true;
  const onAbort = (): void => {
    void reader.cancel().catch(() => {});
  };

  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", onAbort, { once: true });
    while (streaming) {
      const res = await reader.read();
      signal.throwIfAborted();
      if (res.done) {
        buffer += decoder.decode() + "\n";
        streaming = false;
      } else {
        buffer += decoder.decode(res.value, { stream: true });
      }

      // 最后一个字符是回车时，要等下一块才能确认是否为 CRLF。
      for (;;) {
        const end = findLineEnd(buffer, streaming);
        if (end < 0) {
          if (buffer.length > MAX_EVENT) {
            throw new Error("SSE 单行过长");
          }
          break;
        }
        const line = buffer.slice(0, end);
        const sep = buffer.charAt(end) === "\r" && buffer.charAt(end + 1) === "\n" ? 2 : 1;
        buffer = buffer.slice(end + sep);
        const event = handleLine(line);
        if (event !== undefined) {
          signal.throwIfAborted();
          yield event;
        }
      }

      // 有些服务的最后一条事件后面没有空行。
      if (!streaming && data.length > 0) {
        const last = data.join("\n");
        data = [];
        size = 0;
        yield last;
      }
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
    // 收到终止事件后，调用方可能提前退出读取。
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }

  /** 定位下一个行分隔符，live 为 false 时视 \r 为独立行结束符 */
  function findLineEnd(buf: string, live: boolean): number {
    const nl = buf.indexOf("\n");
    const cr = buf.indexOf("\r");
    if (nl >= 0 && (cr < 0 || nl < cr)) {
      return nl;
    }
    if (cr >= 0) {
      if (live && cr === buf.length - 1) {
        return -1;
      }
      return cr;
    }
    return -1;
  }

  /** 处理单行，仅收集 data 字段，空行触发派发，返回事件文本或 undefined */
  function handleLine(line: string): string | undefined {
    if (line.startsWith(":")) {
      return undefined; // 注释行，忽略
    }
    if (line === "data") {
      return pushData("");
    }
    if (line.startsWith("data:")) {
      // 仅移除冒号后紧跟的一个空格
      return pushData(line.startsWith("data: ") ? line.slice(6) : line.slice(5));
    }
    if (line.length === 0) {
      if (data.length === 0) {
        return undefined; // 无内容的空行不产出
      }
      const event = data.join("\n"); // 多行 data 以换行拼接
      data = [];
      size = 0;
      return event;
    }
    return undefined; // event:/id:/retry: 等元数据一律忽略
  }

  /** 收集一条 data 并计入事件大小，超过 1MiB 抛错且不携带原始数据 */
  function pushData(value: string): string | undefined {
    size += Buffer.byteLength(value) + 1;
    if (size > MAX_EVENT) {
      throw new Error("SSE 事件超过 1MiB 上限");
    }
    data.push(value);
    return undefined;
  }
}
