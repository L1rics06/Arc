import { expect, test } from "bun:test";
import type { ScreenPort } from "../src/chat/contracts";
import { screenOnce } from "../src/plugins/screen-once";
import { createScreenRuntime } from "../src/runtime/screen";

const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const bytes = Buffer.from(pixel, "base64");

/** 只注入合成图，记录每次 Cordis 挂载或卸载交出的入口。 */
function fixture() {
  const changes: (ScreenPort | undefined)[] = [];
  const runtime = createScreenRuntime((port) => changes.push(port));
  return { runtime, changes };
}

test("单次看屏拒绝越权定义和非 PNG 返回值，出错后可以再次调用", async () => {
  const { runtime, changes } = fixture();
  let attempts = 0;
  const plugin = screenOnce(async () => (++attempts === 1 ? Buffer.from("bad") : bytes));
  try {
    const invalid = { ...plugin, permission: "screen.observe" };
    expect(() => runtime.enable(invalid as typeof plugin)).toThrow();
    expect(runtime.enabled()).toBe(false);

    runtime.enable(plugin);
    runtime.enable(plugin);
    await Bun.sleep(0);
    expect(changes).toHaveLength(1);
    const port = changes[0]!;
    const { signal } = new AbortController();
    await expect(port.capture(signal)).rejects.toThrow("截图");
    expect(await port.capture(signal)).toBe("data:image/png;base64," + pixel);
  } finally {
    await runtime.close();
  }

  expect(changes[0]?.signal.aborted).toBe(true);
  expect(changes.at(-1)).toBeUndefined();
  runtime.enable(plugin);
  expect(runtime.enabled()).toBe(false);
});

test("单次看屏禁止并发，卸载撤销旧入口，重挂后迟到的图不能回填", async () => {
  const { runtime, changes } = fixture();
  const pending = Promise.withResolvers<Uint8Array>();
  const calls: AbortSignal[] = [];
  try {
    runtime.enable(
      screenOnce((signal) => {
        calls.push(signal);
        return pending.promise;
      }),
    );
    await Bun.sleep(0);

    const old = changes[0]!;
    const { signal } = new AbortController();
    const result = old.capture(signal);
    expect(await old.capture(signal)).toBeUndefined();
    expect(calls).toHaveLength(1);

    await runtime.disable();
    expect(calls[0]?.aborted).toBe(true);
    expect(changes.at(-1)).toBeUndefined();
    runtime.enable(screenOnce(async () => bytes));
    await Bun.sleep(0);

    const current = changes.at(-1)!;
    expect(current.generation).toBeGreaterThan(old.generation);
    pending.resolve(bytes);
    expect(await result).toBeUndefined();
    expect(await old.capture(signal)).toBeUndefined();
    expect(await current.capture(signal)).toBe("data:image/png;base64," + pixel);
  } finally {
    await runtime.close();
  }
});

test("用户中止单次看屏不卸载插件，迟到的图仍会丢弃", async () => {
  const { runtime, changes } = fixture();
  const pending = Promise.withResolvers<Uint8Array>();
  try {
    runtime.enable(screenOnce(() => pending.promise));
    await Bun.sleep(0);

    const caller = new AbortController();
    const port = changes[0]!;
    const result = port.capture(caller.signal);
    caller.abort();
    pending.resolve(bytes);

    expect(await result).toBeUndefined();
    expect(port.signal.aborted).toBe(false);
    expect(await port.capture(new AbortController().signal)).toBe("data:image/png;base64," + pixel);
  } finally {
    await runtime.close();
  }
});
