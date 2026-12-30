import { ChatError } from "../chat/contracts";
import type { ObservationFrame } from "../runtime/observer";
import { attachment } from "../runtime/png";
import { probeDesktop, watchDesktop } from "./capture";

/** 受信脚本的首行固定标识。观察范围是主显示器所在的交互桌面，不附带窗口、标题或进程信息。 */
const marker = "desktop";

/** 解析受信脚本的输出：首行是固定标识，其后只能是 PNG。任何多余内容都拒收。 */
function parseSample(bytes: Uint8Array) {
  const separator = bytes.indexOf(10);
  if (
    separator !== marker.length ||
    Buffer.from(bytes.subarray(0, separator)).toString("utf8") !== marker
  ) {
    throw new ChatError("观察来源无效。");
  }

  return { png: bytes.subarray(separator + 1) };
}

/** 仅在交互桌面上读取一次主屏，遮住宿主给出的 Arc 窗口。锁屏、空白画面或异常尺寸都跳过。 */
export async function captureDesktop(
  cover: readonly number[],
  signal: AbortSignal,
): Promise<ObservationFrame | undefined> {
  const frame = await watchDesktop(cover, signal);
  signal.throwIfAborted();
  if (!frame) {
    return;
  }

  const { png } = parseSample(frame.bytes);
  return { image: attachment(png), invalidated: frame.invalidated };
}

/** 外发与入库前分别确认仍在交互桌面，只读状态，不重新采图。 */
export async function stillDesktop(signal: AbortSignal) {
  signal.throwIfAborted();

  const bytes = await probeDesktop(signal);
  signal.throwIfAborted();
  return !!bytes && parseSample(bytes).png.length === 0;
}
