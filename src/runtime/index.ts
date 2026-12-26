import { Context, type Fiber } from "cordis";
import { plan as selectCapability } from "../agent";
import {
  type Handler,
  isId,
  type Loaders,
  type Meeting,
  type Plan,
  type Request,
} from "../contracts";
import { type createAuthority, samePlan } from "./authority";
import { loaders } from "./builtins";
import { Drafts, snapshot } from "./drafts";
import { bounded, propose, registration, Timeout } from "./lifecycle";
import { type Cleanup, type Reason, Tasks } from "./tasks";
import { createVersions, keyOf } from "./versions";

declare module "cordis" {
  interface Context {
    arcDrafts: Drafts;
  }

  interface Events {
    "arc:meeting"(generation: number, input: Meeting): Promise<void>;
  }
}

type Consume = ReturnType<typeof createAuthority>["consume"];

type Slot = {
  key: string;
  project: string;
  generation: number;
  ready(): boolean;
  stop(reason: Reason): Promise<Cleanup>;
};

/** 创建会话级运行时。任务共享草稿服务，各自持有授权、订阅和清理动作。 */
export function createRuntime(consume: Consume, sources: Loaders = loaders, drainMs = 2000) {
  if (!Number.isSafeInteger(drainMs) || drainMs < 1 || drainMs > 2_147_483_647) {
    throw Error("invalid timeout");
  }

  const root = new Context();
  const drafts = new Drafts();
  root.provide("arcDrafts", drafts);

  const tasks = new Tasks();
  const slots = new Map<string, Slot>();

  // 同一版本的实例共用入口。发现残留后，一并停止仍在使用它的任务。
  const versions = createVersions(sources, drainMs, (key) => {
    for (const slot of slots.values()) {
      if (slot.key === key) {
        void slot.stop("isolated");
      }
    }
  });

  let closing: Promise<Cleanup> | undefined;

  function plan(request: Request) {
    return selectCapability(request, versions.catalog());
  }

  /** 核验计划并挂载一个任务。只有插件初始化完成后，任务才开始接收事件。 */
  async function start(request: Plan, ticket: object) {
    if (closing) {
      throw Error("closed");
    }

    // 规划和确认之间可能发生换版。重新匹配清单，防止旧授权落到新入口。
    const task = plan(request);
    const manifest = versions.manifest(task.capability);
    const key = keyOf(manifest);
    const load = versions.load(key);
    const { taskId: id, project } = task;

    let grant: ReturnType<Consume>;
    try {
      if (!samePlan(task, request) || !load || versions.isolated(key) || slots.has(id)) {
        throw Error("unavailable");
      }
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

    // 先登记实例再异步加载，这样加载期间也能按代次取消。
    const slot: Slot = { key, project, generation: current, ready: () => mounted && valid(), stop };
    slots.set(id, slot);

    /** 写入资格跟随原实例。换版不打断旧任务，撤权或同名重启会让旧回调失效。 */
    function valid() {
      return (
        !closing &&
        !signal.aborted &&
        !grant.signal.aborted &&
        Date.now() < grant.expiresAt &&
        slots.get(id) === slot &&
        !versions.isolated(key)
      );
    }

    /** 先阻止新写入，再异步释放资源。重复停止时共用第一次的清理结果。 */
    function stop(reason: Reason) {
      if (signal.aborted) {
        return finished.promise;
      }

      tasks.record(current, reason);
      mounted = false;
      clearTimeout(timer);
      grant.signal.removeEventListener("abort", revoked);

      controller.abort();
      interrupted.reject(Error("cancelled"));

      void release();
      return finished.promise;
    }

    /** 清理超时只说明无法确认释放，此时需要隔离该版本。 */
    async function release() {
      // 插件初始化同步撤权时，等 inject 返回并登记 fiber 后再回收。
      await Promise.resolve();

      try {
        if (fiber) {
          await bounded(fiber.dispose(), drainMs);
        }
      } catch {
        cleanupFailed = true;
      }

      if (slots.get(id) === slot) {
        slots.delete(id);
      }
      if (cleanupFailed) {
        versions.isolate(key);
      }

      const result = cleanupFailed ? "quarantined" : "released";
      tasks.record(current, result);
      finished.resolve(result);
    }

    function revoked() {
      void stop("revoked");
    }

    function armExpiry() {
      const remaining = grant.expiresAt - Date.now();
      if (remaining <= 0) {
        void stop("expired");
      } else {
        // 超长授权分段计时，每次唤醒都按原截止时间重新计算。
        timer = setTimeout(armExpiry, Math.min(remaining, 2_147_483_647));
      }
    }

    /** 跟踪一次会议处理。任务在等待期间失效时，丢弃结果并结束计数。 */
    async function handleMeeting(ctx: Context, handler: Handler, input: Meeting) {
      tasks.pending(current, 1);

      try {
        const proposal = await propose(handler, input);

        // 同步提交点复查授权、实例代次与来源修订号，旧任务继续使用已固定的版本。
        const accepted = slot.ready() && ctx.arcDrafts.commit(project, input, proposal);
        tasks.record(current, accepted ? "proposed" : "discarded");
      } catch {
        if (!slot.ready()) {
          tasks.record(current, "discarded");
          return;
        }

        tasks.record(current, "proposal-failed");
        throw Error("proposal failed");
      } finally {
        tasks.pending(current, -1);
      }
    }

    /** 把插件资源和在途处理绑定到同一个 Cordis 实例。 */
    async function mount() {
      if (!valid()) {
        throw Error("cancelled");
      }

      // 加载模块期间可能撤权。再次检查通过后才能执行插件入口。
      const activate = await load!();
      if (!valid()) {
        throw Error("cancelled");
      }

      fiber = root.inject(["arcDrafts"], async (ctx) => {
        // 初始化异常时 Cordis 可能在 start 收到拒绝之前就开始回收。
        const resources = registration(AbortSignal.any([signal, ctx.fiber.signal]));
        ctx.effect(() => async () => {
          if (!(await resources.dispose(drainMs))) {
            cleanupFailed = true;
          }
        });

        if (
          !manifest.permissions.includes("meeting.read") ||
          !manifest.permissions.includes("draft.propose")
        ) {
          throw Error("denied");
        }

        const handler = await resources.mount(activate);
        if (!valid()) {
          return;
        }

        ctx.on("arc:meeting", async (generation, input) => {
          if (generation !== current || !slot.ready() || !ctx.arcDrafts.accept(project, input)) {
            return;
          }

          // 由 Cordis 跟踪异步处理，卸载时才能等待正在执行的回调。
          await ctx.fiber.task(() => handleMeeting(ctx, handler, input));
        });
      });

      await fiber;
    }

    // 先接好取消和到期通知，再让微任务开始加载。停止信号可以提前结束等待。
    try {
      const loading = Promise.race([Promise.resolve().then(mount), interrupted.promise]);
      grant.signal.addEventListener("abort", revoked, { once: true });
      armExpiry();

      await bounded(loading, drainMs);
      if (!valid()) {
        throw Error("cancelled");
      }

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

  /** 只向一个可用实例投递会议。同一项目有多个监听者时必须指定代次。 */
  async function publish(project: string, meeting: Meeting, generation?: number) {
    if (closing) {
      throw Error("closed");
    }
    if (!isId(project)) {
      throw Error("invalid project");
    }

    const input = snapshot(meeting);
    const targets = [...slots.values()].filter(
      (s) =>
        s.project === project &&
        s.ready() &&
        (generation === undefined || generation === s.generation),
    );

    if (targets.length > 1) {
      throw Error("ambiguous task");
    }
    // 广播时没有监听者可以忽略。定向发送失败则要让调用方知道目标已经失效。
    if (!targets[0]) {
      if (generation !== undefined) {
        throw Error("unavailable");
      }
      return;
    }

    try {
      await root.parallel("arc:meeting", targets[0].generation, input);
    } catch (error) {
      // 每次只分派给一个实例，对调用者保留宿主已经脱敏的领域错误。
      if (error instanceof AggregateError && error.errors.length === 1) {
        throw error.errors[0];
      }
      throw Error("dispatch failed");
    }
  }

  /** 任务名可以复用，旧句柄只能取消与自己代次相同的实例。 */
  function cancel(generation: number) {
    const entry = tasks.inspect(generation);
    const slot = entry && slots.get(entry.plan.taskId);

    if (slot?.generation === generation) {
      return slot.stop("cancelled");
    }

    return Promise.resolve(entry?.cleanup);
  }

  /** 从已释放的任务恢复请求，按当前清单重新规划，后续启动仍需新授权。 */
  function replan(generation: number) {
    const entry = tasks.inspect(generation);
    if (closing || !entry || entry.status !== "finished" || entry.cleanup !== "released") {
      throw Error("unavailable");
    }

    return plan(entry.plan);
  }

  /** 等待预检与各任务先停止，再释放共享服务。并发关闭共用同一个结果。 */
  function close() {
    return (closing ??= Promise.resolve().then(async (): Promise<Cleanup> => {
      await Promise.all([
        versions.close(),
        ...[...slots.values()].map((slot) => slot.stop("stopped")),
      ]);

      try {
        await bounded(root.fiber.dispose(), drainMs);
      } catch {
        return "quarantined";
      }

      return versions.list().some((v) => v.quarantined) ? "quarantined" : "released";
    }));
  }

  return {
    plan,
    start,
    cancel,
    replan,
    publish,
    close,

    switchVersion: (id: string, version: number) =>
      closing ? Promise.reject(Error("closed")) : versions.switchVersion(id, version),
    versions: versions.list,
    changes: versions.changes,

    inspect: (generation: number) => tasks.inspect(generation),
    list: (project?: string) => tasks.list(project),
    history: () => tasks.history(),
    drafts: (project: string) => drafts.list(project),
  };
}
