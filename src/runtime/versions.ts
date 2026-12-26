import type { Loaders, Manifest } from "../contracts";
import { catalog, releases } from "./builtins";
import { preflight, UnsafeCleanup } from "./preflight";

export function keyOf(m: Manifest) {
  return m.id + "@" + m.version;
}

type Change = Readonly<{
  id: string;
  from: number;
  to: number;
  epoch: number;
  time: number;
  result: "switched" | "rejected" | "quarantined";
}>;

/** 管理当前会话的生效版本和隔离记录。每个新任务在接单时固定自己的入口。 */
export function createVersions(sources: Loaders, ms: number, onIsolation: (key: string) => void) {
  const registry = new Map(sources);
  const active = new Map(catalog.map((m) => [m.id, Object.freeze({ ...m, epoch: 0 as number })]));
  const quarantined = new Set<string>();
  const changes: Change[] = [];

  const shutdown = new AbortController();
  let switching: Promise<void> | undefined;

  function isolate(key: string) {
    if (quarantined.has(key)) {
      return;
    }

    quarantined.add(key);
    onIsolation(key);
  }

  /** 在旧版继续接单时检查候选，只有兼容性、试运行和资源清理都通过才切换。 */
  async function stage(current: Manifest & { epoch: number }, next: Manifest) {
    const key = keyOf(next);
    const load = registry.get(key);
    let result: Change["result"] = "rejected";

    try {
      if (
        !load ||
        quarantined.has(key) ||
        current.intent !== next.intent ||
        next.permissions.length !== current.permissions.length ||
        !next.permissions.every((p) => current.permissions.includes(p))
      ) {
        throw Error("unavailable");
      }

      // 预检会让出执行权。返回时宿主可能已关闭，目标版本也可能刚被隔离。
      const activate = await preflight(load, shutdown.signal, ms);
      if (shutdown.signal.aborted || quarantined.has(key)) {
        throw Error("unavailable");
      }

      // 入口和代次必须同步更新。即使切回旧版，也要让切换前的待用凭据失效。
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
      changes.push(
        Object.freeze({
          id: next.id,
          from: current.version,
          to: next.version,
          epoch: active.get(next.id)!.epoch,
          time: Date.now(),
          result,
        }),
      );

      if (changes.length > 128) {
        changes.shift();
      }
    }
  }

  /** 升级和回切复用同一流程。同一时刻只允许一个候选进入预检。 */
  async function switchVersion(id: string, version: number) {
    if (shutdown.signal.aborted) {
      throw Error("closed");
    }
    if (switching) {
      throw Error("switch busy");
    }

    const current = active.get(id);
    const next = releases.find((m) => m.id === id && m.version === version);
    if (!current || !next || current.version === version) {
      throw Error("invalid version");
    }

    // 先占用切换位置，再在微任务里加载插件，避免初始化期间重入。
    switching = Promise.resolve().then(() => stage(current, next));
    try {
      await switching;
    } finally {
      switching = undefined;
    }
  }

  async function close() {
    shutdown.abort();
    // 切换失败已由发起方接收，关闭流程只等待预检结束。
    await switching?.catch(() => {});
  }

  return {
    catalog: () => [...active.values()],
    manifest: (id: string) => active.get(id)!,
    load: (key: string) => registry.get(key),
    isolated: (key: string) => quarantined.has(key),
    list: () =>
      releases.map((m) =>
        Object.freeze({
          id: m.id,
          version: m.version,
          active: active.get(m.id)?.version === m.version,
          available: registry.has(keyOf(m)) && !quarantined.has(keyOf(m)),
          quarantined: quarantined.has(keyOf(m)),
        }),
      ),
    changes: () => [...changes],
    switchVersion,
    isolate,
    close,
  };
}
