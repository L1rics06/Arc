/** 单次主屏工具只产出 PNG，调用与发给模型的许可分别由宿主核验。 */
export function screenOnce(capture: (signal: AbortSignal) => Promise<Uint8Array | undefined>) {
  return Object.freeze({
    id: "screen.once",
    version: 1,
    permission: "screen.primary.once",
    capture,
  });
}
