import { Context, type Fiber } from "cordis";
import { plan as selectCapability } from "../agent";
import { samePlan, type createAuthority } from "./authority";
import { loaders } from "./builtins";
import { isId, type Loaders, type Meeting, type Plan, type Request } from "../contracts";
import { Drafts, snapshot } from "./drafts";
import { bounded, propose, registration, Timeout } from "./lifecycle";
import { Tasks, type Cleanup, type Reason } from "./tasks";
import { createVersions, keyOf } from "./versions";

declare module "cordis" {
  interface Context { arcDrafts: Drafts }
  interface Events { "arc:meeting"(generation: number, input: Meeting): Promise<void> }
}

type Consume = ReturnType<typeof createAuthority>["consume"];
type Slot = {
  key: string;
  project: string;
  generation: number;
  ready(): boolean;
  stop(reason: Reason): Promise<Cleanup>;
};

export function createRuntime(consume: Consume, sources: Loaders = loaders, drainMs = 2000) {
  if (!Number.isSafeInteger(drainMs) || drainMs < 1 || drainMs > 2_147_483_647) throw Error("invalid timeout");
  const root = new Context();
  const drafts = new Drafts();
  root.provide("arcDrafts", drafts);
  const tasks = new Tasks();
  const slots = new Map<string, Slot>();
  const versions = createVersions(sources, drainMs, key => {
    for (const slot of slots.values()) if (slot.key === key) void slot.stop("isolated");
  });
  let closing: Promise<Cleanup> | undefined;

  function plan(request: Request) {
    return selectCapability(request, versions.catalog());
  }

  async function start(request: Plan, ticket: object) {
    if (closing) throw Error("closed");
    const task = plan(request);
    const manifest = versions.manifest(task.capability);
    const key = keyOf(manifest);
    const load = versions.load(key);
    const { taskId: id, project } = task;
    let grant: ReturnType<Consume>;
    try {
      if (!samePlan(task, request) || !load || versions.isolated(key) || slots.has(id))
        throw Error("unavailable");
      grant = consume(ticket, task, manifest);
    } catch (error) {
      tasks.begin(task);
      throw error;
    }

    const current = tasks.begin(task, manifest.permissions, grant.expiresAt);
    const controller = new AbortController();
    const { signal } = controller;
    let mounted = false;
    let cleanupFailed = false;
    let fiber: Fiber | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const finished = Promise.withResolvers<Cleanup>();
    const interrupted = Promise.withResolvers<never>();
    const slot: Slot = { key, project, generation: current, ready: () => mounted && valid(), stop };
    slots.set(id, slot);

    function valid() {
      return !closing && !signal.aborted && !grant.signal.aborted && Date.now() < grant.expiresAt
        && slots.get(id) === slot && !versions.isolated(key);
    }

    function stop(reason: Reason) {
      if (signal.aborted) return finished.promise;
      tasks.record(current, reason);
      mounted = false;
      clearTimeout(timer);
      grant.signal.removeEventListener("abort", revoked);
      controller.abort();
      interrupted.reject(Error("cancelled"));
      void release();
      return finished.promise;
    }

    async function release() {
      // 插件初始化同步撤权时，等 inject 返回并登记 fiber 后再回收。
      await Promise.resolve();
      try { if (fiber) await bounded(fiber.dispose(), drainMs); } catch { cleanupFailed = true; }
      if (slots.get(id) === slot) slots.delete(id);
      if (cleanupFailed) versions.isolate(key);
      const result = cleanupFailed ? "quarantined" : "released";
      tasks.record(current, result);
      finished.resolve(result);
    }

    function revoked() { void stop("revoked"); }
    function armExpiry() {
      const remaining = grant.expiresAt - Date.now();
      if (remaining <= 0) void stop("expired");
      else timer = setTimeout(armExpiry, Math.min(remaining, 2_147_483_647));
    }

    async function mount() {
      if (!valid()) throw Error("cancelled");
      const activate = await load!();
      if (!valid()) throw Error("cancelled");
      fiber = root.inject(["arcDrafts"], async ctx => {
        // 初始化异常时 Cordis 可能在 start 收到拒绝之前就开始回收。
        const resources = registration(AbortSignal.any([signal, ctx.fiber.signal]));
        ctx.effect(() => async () => {
          if (!await resources.dispose(drainMs)) cleanupFailed = true;
        });
        if (!manifest.permissions.includes("meeting.read") || !manifest.permissions.includes("draft.propose"))
          throw Error("denied");
        const handler = await resources.mount(activate);
        if (!valid()) return;
        ctx.on("arc:meeting", async (generation, input) => {
          if (generation !== current || !slot.ready() || !ctx.arcDrafts.accept(project, input)) return;
          await ctx.fiber.task(async () => {
            tasks.pending(current, 1);
            try {
              const proposal = await propose(handler, input);
              // 同步提交点复查授权、实例代次与来源修订号，旧任务继续使用已固定的版本。
              const accepted = slot.ready() && ctx.arcDrafts.commit(project, input, proposal);
              tasks.record(current, accepted ? "proposed" : "discarded");
            } catch {
              if (!slot.ready()) { tasks.record(current, "discarded"); return; }
              tasks.record(current, "proposal-failed");
              throw Error("proposal failed");
            } finally { tasks.pending(current, -1); }
          });
        });
      });
      await fiber;
    }

    try {
      const loading = Promise.race([Promise.resolve().then(mount), interrupted.promise]);
      grant.signal.addEventListener("abort", revoked, { once: true });
      armExpiry();
      await bounded(loading, drainMs);
      if (!valid()) throw Error("cancelled");
      mounted = true;
      tasks.record(current, "mounted");
      return Object.freeze({
        generation: current,
        cancel: () => stop("cancelled"),
        done: finished.promise,
      });
    } catch (error) {
      await stop(error instanceof Timeout ? "timeout" : "failed");
      throw Error("activation failed");
    }
  }

  async function publish(project: string, meeting: Meeting, generation?: number) {
    if (closing) throw Error("closed");
    if (!isId(project)) throw Error("invalid project");
    const input = snapshot(meeting);
    const targets = [...slots.values()].filter(s => s.project === project && s.ready()
      && (generation === undefined || generation === s.generation));
    if (targets.length > 1) throw Error("ambiguous task");
    if (!targets[0]) {
      if (generation !== undefined) throw Error("unavailable");
      return;
    }
    try {
      await root.parallel("arc:meeting", targets[0].generation, input);
    } catch (error) {
      // 每次只分派给一个实例，对调用者保留宿主已经脱敏的领域错误。
      if (error instanceof AggregateError && error.errors.length === 1) throw error.errors[0];
      throw Error("dispatch failed");
    }
  }

  function cancel(generation: number) {
    const entry = tasks.inspect(generation);
    const slot = entry && slots.get(entry.plan.taskId);
    if (slot?.generation === generation) return slot.stop("cancelled");
    return Promise.resolve(entry?.cleanup);
  }

  function replan(generation: number) {
    const entry = tasks.inspect(generation);
    if (closing || !entry || entry.status !== "finished" || entry.cleanup !== "released")
      throw Error("unavailable");
    return plan(entry.plan);
  }

  function close() {
    return closing ??= Promise.resolve().then(async (): Promise<Cleanup> => {
      await Promise.all([versions.close(), ...[...slots.values()].map(slot => slot.stop("stopped"))]);
      try { await bounded(root.fiber.dispose(), drainMs); }
      catch { return "quarantined"; }
      return versions.list().some(v => v.quarantined) ? "quarantined" : "released";
    });
  }

  return {
    plan, start, cancel, replan, publish, close,
    switchVersion: (id: string, version: number) => closing
      ? Promise.reject(Error("closed")) : versions.switchVersion(id, version),
    versions: versions.list, changes: versions.changes,
    inspect: (generation: number) => tasks.inspect(generation),
    list: (project?: string) => tasks.list(project),
    history: () => tasks.history(), drafts: (project: string) => drafts.list(project),
  };
}
