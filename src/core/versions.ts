import { plan } from "./agent";
import { catalog, releases } from "./builtins";
import type { Loaders, Manifest, Request } from "./contracts";
import { preflight, UnsafeCleanup } from "./preflight";

export function keyOf(m: Manifest) { return m.id + "@" + m.version; }

type Change = Readonly<{
  id: string; from: number; to: number; epoch: number; time: number;
  result: "switched" | "rejected" | "quarantined";
}>;

export function createVersions(sources: Loaders, ms: number, onIsolation: (key: string) => void) {
  const registry = new Map(sources);
  const active = new Map(catalog.map(m => [m.id, Object.freeze({ ...m, epoch: 0 as number })]));
  const quarantined = new Set<string>();
  const changes: Change[] = [];
  const shutdown = new AbortController();
  let switching: Promise<void> | undefined;

  function isolate(key: string) {
    if (quarantined.has(key)) return;
    quarantined.add(key);
    onIsolation(key);
  }

  async function stage(current: Manifest & { epoch: number }, next: Manifest) {
    const key = keyOf(next);
    const load = registry.get(key);
    let result: Change["result"] = "rejected";
    try {
      if (!load || quarantined.has(key) || current.intent !== next.intent ||
          next.permissions.length !== current.permissions.length ||
          !next.permissions.every(p => current.permissions.includes(p))) throw Error("unavailable");
      const activate = await preflight(load, shutdown.signal, ms);
      if (shutdown.signal.aborted || quarantined.has(key)) throw Error("unavailable");
      // 串行切换。同步提交前，现有路由继续接单，已取出的加载函数不受影响。
      registry.set(key, async () => activate);
      active.set(next.id, Object.freeze({ ...next, epoch: current.epoch + 1 }));
      result = "switched";
    } catch (error) {
      if (error instanceof UnsafeCleanup) {
        result = "quarantined";
        isolate(key);
      }
      throw error;
    } finally {
      changes.push(Object.freeze({ id: next.id, from: current.version, to: next.version,
        epoch: active.get(next.id)!.epoch, time: Date.now(), result }));
      if (changes.length > 128) changes.shift();
    }
  }

  async function switchVersion(id: string, version: number) {
    if (shutdown.signal.aborted) throw Error("closed");
    if (switching) throw Error("switch busy");
    const current = active.get(id);
    const next = releases.find(m => m.id === id && m.version === version);
    if (!current || !next || current.version === version) throw Error("invalid version");
    switching = Promise.resolve().then(() => stage(current, next));
    try { await switching; } finally { switching = undefined; }
  }

  async function close() {
    shutdown.abort();
    await switching?.catch(() => {});
  }

  return {
    plan: (request: Request) => plan(request, [...active.values()]),
    manifest: (id: string) => active.get(id)!,
    load: (key: string) => registry.get(key),
    isolated: (key: string) => quarantined.has(key),
    list: () => releases.map(m => Object.freeze({
      id: m.id, version: m.version, active: active.get(m.id)?.version === m.version,
      available: registry.has(keyOf(m)) && !quarantined.has(keyOf(m)),
      quarantined: quarantined.has(keyOf(m)),
    })),
    changes: () => [...changes], switchVersion, isolate, close,
  };
}
