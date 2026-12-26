import type { Plugin } from "../contracts";
import { snapshot } from "./drafts";
import { bounded, propose, registration, Timeout } from "./lifecycle";

export class UnsafeCleanup extends Error {}

const sample = snapshot({
  id: "preflight", title: "  合成   例会  ", startsAt: "2026-12-27T15:30:00+08:00", revision: 1,
});

// 无正式事件源、凭据或存储。返回通过试运行的同一入口，避免再次加载时被替换。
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
    if (!await stage.dispose(ms) || unsafe) throw new UnsafeCleanup("preflight quarantined");
  }
}
