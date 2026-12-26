import type { Plugin } from "../contracts";
import { snapshot } from "./drafts";
import { bounded, propose, registration, Timeout } from "./lifecycle";

export class UnsafeCleanup extends Error {}

const sample = snapshot({
  id: "preflight",
  title: "  合成   例会  ",
  startsAt: "2026-12-27T15:30:00+08:00",
  revision: 1,
});

/** 用隔离的合成会议试运行，返回实际通过检查的入口，避免正式加载时被替换。 */
export async function preflight(load: () => Promise<Plugin>, signal: AbortSignal, ms: number) {
  const controller = new AbortController();
  const stage = registration(controller.signal);
  const abort = () => controller.abort();

  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  let unsafe = false;

  async function check() {
    const activate = await load();
    const handler = await stage.mount(activate);
    await propose(handler, sample);
    return activate;
  }

  try {
    return await bounded(check(), ms);
  } catch (error) {
    unsafe = error instanceof Timeout;
    throw Error("preflight failed");
  } finally {
    signal.removeEventListener("abort", abort);
    controller.abort();

    // 超时后插件可能仍在执行。即使清理钩子正常返回，也不能宣布该版本可用。
    if (!(await stage.dispose(ms)) || unsafe) {
      throw new UnsafeCleanup("preflight quarantined");
    }
  }
}
