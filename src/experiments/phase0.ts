import { Context, type Fiber } from "cordis";
import assert from "node:assert/strict";
import { Preferences } from "./memory";

type Grant = ReturnType<Preferences["grant"]>;
type Report = (event: string, data?: Record<string, unknown>) => void;

declare module "cordis" {
  interface Context { arcRead: Grant["read"] }
  interface Events { "arc:check"(): void }
}

export function discover(json: string): string[] {
  const list: unknown = JSON.parse(json);
  const ids = new Set<string>();
  if (!Array.isArray(list)) throw Error("manifest list");
  for (const item of list) {
    if (typeof item?.id !== "string" || !/^sample-\d+$/.test(item.id)
      || item.entry !== "probe" || item.version !== 1 || ids.has(item.id))
      throw Error("invalid manifest");
    ids.add(item.id);
  }
  return [...ids];
}

export function startRuntime(path: string) {
  const store = new Preferences(path);
  const root = new Context();
  const session = new AbortController();
  const chat = store.grant("synthetic-qq", true, session.signal);
  const read = chat.read;
  root.provide("arcRead", read);
  const active = new Set<string>();
  let calls = 0;
  const errors: unknown[] = [];
  root[Context.components].on("error", (_, error) => errors.push(error));

  function mount(id: string, fail = false) {
    let snapshot: ReturnType<typeof read> | undefined;
    let late: Grant["read"] | undefined;
    const fiber = root.inject(["arcRead"], ctx => {
      const signal = ctx.fiber.signal;
      const scopedRead = () => {
        if (signal.aborted) throw Error("cancelled");
        return ctx.arcRead();
      };
      late = scopedRead;
      snapshot = scopedRead();
      ctx.effect(() => {
        if (active.has(id)) throw Error("duplicate");
        active.add(id);
        const timer = setTimeout(() => { calls++; }, 86_400_000);
        return () => { clearTimeout(timer); active.delete(id); };
      });
      ctx.on("arc:check", () => { calls++; });
      if (fail) throw Error("injected");
    });
    return { fiber, snapshot: () => snapshot, late: () => late!() };
  }

  async function verify(step: "save" | "restore") {
    const pet = store.grant("synthetic-qq", true, session.signal);
    const other = store.grant("synthetic-qq", false, session.signal);
    assert.throws(other.read, /denied/);
    if (step === "save") assert.equal(chat.confirm("op1", 0, "use-body"), 1);
    const task = mount("calendar");
    await task.fiber;
    assert.deepEqual(task.snapshot(), { version: 1, value: "use-body" });
    await task.fiber.dispose();
    assert.throws(task.late, /cancelled/);
    assert.equal(chat.confirm("op1", 0, "use-body"), 1);
    if (step === "restore") {
      assert.equal(pet.confirm("undo", 1, null), 2);
      assert.deepEqual(chat.read(), { version: 2, value: null });
      assert.throws(() => chat.confirm("stale", 1, "stale"), /conflict/);
      store.offline = true;
      assert.throws(chat.read, /offline/);
      store.offline = false;
    }
  }

  async function exercise(json: string, report: Report, hold = 0) {
    let start = performance.now();
    const ids = discover(json);
    assert.equal(ids.length, 100);
    const batch: Fiber[] = [];
    async function mark(event: string) {
      report(event, { ms: performance.now() - start, active: active.size,
        rss: process.memoryUsage.rss(), calls });
      if (hold) await Bun.sleep(hold);
      start = performance.now();
    }
    await mark("discovered");
    for (const id of ids) {
      const { fiber } = mount(id);
      batch.push(fiber);
      await fiber;
      if (batch.length === 1) await mark("one");
    }
    await mark("hundred");
    const before = calls;
    root.emit("arc:check");
    assert.equal(calls - before, 100);
    for (const fiber of batch.reverse()) await fiber.dispose();
    await mark("released");
    for (let round = 1; round <= 100; round++) {
      const ok = mount("live");
      await ok.fiber;
      const crash = mount("failure", true);
      assert.equal((await crash.fiber.settle()).state, "FAILED");
      assert.equal((errors.shift() as Error).message, "injected");
      const previous = calls;
      root.emit("arc:check");
      assert.equal(calls - previous, 1);
      await crash.fiber.dispose();
      await ok.fiber.dispose();
      assert.throws(ok.late, /cancelled/);
      root.emit("arc:check");
      assert.equal(calls - previous, 1);
      assert.equal(active.size, 0);
      if (round % 20 === 0) await mark("round-" + round);
    }
    assert.equal(errors.length, 0);
    await mark("passed");
  }

  async function stop() {
    session.abort();
    try { await root.fiber.dispose(); }
    finally { store.close(); }
  }
  return { mount, verify, exercise, stop };
}
