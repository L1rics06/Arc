import { Context, type Fiber } from "cordis";
import { plan } from "./agent";
import { samePlan, type createAuthority } from "./authority";
import { catalog, loaders } from "./builtins";
import { isId, type Loaders, type Meeting, type Plan, type Scope } from "./contracts";
import { Drafts, snapshot } from "./drafts";

declare module "cordis" {
  interface Context { arcDrafts: Drafts }
  interface Events { "arc:meeting"(project: string, input: Meeting): Promise<void> }
}

type Action = "denied" | "loading" | "mounted" | "failed" | "proposed" | "discarded"
  | "cancelled" | "revoked" | "expired" | "stopped" | "released" | "quarantined";
type Entry = Readonly<Plan & { generation: number; action: Action; time: number }>;
type Consume = ReturnType<typeof createAuthority>["consume"];
type Reason = "cancelled" | "revoked" | "expired" | "stopped" | "failed";
type Cleanup = "released" | "quarantined";
type Slot = { stop(reason: Reason): Promise<Cleanup> };

// 超时只撤销写入资格并标记残留，不能强制终止进程内代码。
async function drain(work: Promise<void>, timeout: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error("cleanup timeout")), timeout);
    })]);
  } finally { clearTimeout(timer); }
}

export function createRuntime(consume: Consume, sources: Loaders = loaders, drainMs = 2000) {
  const root = new Context();
  const drafts = new Drafts();
  root.provide("arcDrafts", drafts);
  const registry = new Map(sources);
  const slots = new Map<string, Slot>();
  const quarantined = new Set<string>();
  const history: Entry[] = [];
  let generation = 0;
  let closed = false;

  async function start(request: Plan, ticket: object) {
    if (closed) throw Error("closed");
    const task = plan(request, catalog);
    const manifest = catalog.find(m => m.id === task.capability)!;
    const key = task.capability + "@" + task.version;
    const load = registry.get(key);
    const id = task.taskId;
    const current = ++generation;
    const record = (action: Action) => {
      history.push(Object.freeze({ ...task, generation: current, action, time: Date.now() }));
      if (history.length > 512) history.shift();
    };

    let grant: ReturnType<Consume>;
    try {
      if (!samePlan(task, request) || !load || quarantined.has(key) || slots.has(id))
        throw Error("unavailable");
      grant = consume(ticket, task, manifest);
    } catch (error) {
      record("denied");
      throw error;
    }

    const controller = new AbortController();
    const { signal } = controller;
    let mounted = false;
    let cleanupFailed = false;
    let fiber: Fiber | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const finished = Promise.withResolvers<Cleanup>();
    const interrupted = Promise.withResolvers<never>();
    const slot = { stop };
    slots.set(id, slot);

    function valid() {
      return !closed && !signal.aborted && !grant.signal.aborted && Date.now() < grant.expiresAt
        && slots.get(id) === slot && !quarantined.has(key);
    }

    function stop(reason: Reason) {
      if (signal.aborted) return finished.promise;
      record(reason);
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
      try { if (fiber) await drain(fiber.dispose(), drainMs); } catch { cleanupFailed = true; }
      if (cleanupFailed) quarantined.add(key);
      if (slots.get(id) === slot) slots.delete(id);
      const result = cleanupFailed ? "quarantined" : "released";
      record(result);
      finished.resolve(result);
    }

    function revoked() { void stop("revoked"); }
    function armExpiry() {
      const remaining = grant.expiresAt - Date.now();
      if (remaining <= 0) void stop("expired");
      else timer = setTimeout(armExpiry, Math.min(remaining, 2_147_483_647));
    }

    record("loading");
    try {
      const loading = Promise.race([Promise.resolve().then(() => {
        if (!valid()) throw Error("cancelled");
        return load();
      }), interrupted.promise]);
      grant.signal.addEventListener("abort", revoked, { once: true });
      armExpiry();
      const activate = await loading;
      if (!valid()) throw Error("cancelled");
      fiber = root.inject(["arcDrafts"], async ctx => {
        const scope: Scope = {
          signal,
          onDispose(release) {
            if (!valid() || mounted) throw Error("registration closed");
            ctx.effect(() => async () => {
              try { await release(); } catch { cleanupFailed = true; }
            });
          },
          onMeeting(handler) {
            if (!valid() || mounted || !manifest.permissions.includes("meeting.read") ||
                !manifest.permissions.includes("draft.propose")) throw Error("denied");
            ctx.on("arc:meeting", async (project, input) => {
              if (!mounted || !valid() || project !== task.project) return;
              if (!ctx.arcDrafts.accept(project, input)) return;
              await ctx.fiber.task(async () => {
                try {
                  const proposed = await handler(input);
                  const { title, startsAt } = snapshot({
                    ...input, title: proposed.title, startsAt: proposed.startsAt,
                  });
                  // 同步提交点，异步返回后重新核对代次、授权与来源版本。
                  const accepted = valid() && mounted && ctx.arcDrafts.commit(project, input, { title, startsAt });
                  record(accepted ? "proposed" : "discarded");
                } catch {
                  if (!valid()) { record("discarded"); return; }
                  record("failed");
                  throw Error("proposal failed");
                }
              });
            });
          },
        };
        await activate(Object.freeze(scope));
      });
      await Promise.race([fiber, interrupted.promise]);
      if (!valid()) throw Error("cancelled");
      mounted = true;
      record("mounted");
      return Object.freeze({
        generation: current,
        cancel: () => stop("cancelled"),
        done: finished.promise,
      });
    } catch {
      await stop("failed");
      throw Error("activation failed");
    }
  }

  async function publish(project: string, meeting: Meeting) {
    if (closed) throw Error("closed");
    if (!isId(project)) throw Error("invalid project");
    await root.parallel("arc:meeting", project, snapshot(meeting));
  }

  async function close() {
    closed = true;
    await Promise.all([...slots.values()].map(slot => slot.stop("stopped")));
    await drain(root.fiber.dispose(), drainMs);
  }

  return { start, publish, close, history: () => [...history], drafts: (project: string) => drafts.list(project) };
}
