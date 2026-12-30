import type { Context } from "cordis";
import type { Contract, Expression, Port, Requirement, Value, Watch } from "../capabilities";
import type { Binding, Release } from "./capabilities";
import type { Cleanup } from "./tasks";

/** 宿主绑定本次任务的授权。撤权或过期时必须同时触发 signal，收回持续占用。 */
export interface Grant {
  readonly signal: AbortSignal;
  allows(requirement: Requirement, input: Value): boolean;
}

interface Completion {
  readonly reason: "disposed" | "revoked" | "failed";
  readonly cleanup: Cleanup;
}

/** 每次进入 during 都有独立的一组临时作用。父级失效时先取消，再逆序撤回。 */
class Scope {
  private readonly controller = new AbortController();
  private readonly stack = new DisposableStack();
  readonly signal: AbortSignal;

  constructor(parent: AbortSignal) {
    this.signal = AbortSignal.any([parent, this.controller.signal]);
  }

  defer(release: Release) {
    this.stack.defer(release);
  }

  close() {
    this.controller.abort();
    this.stack.dispose();
  }
}

function validate(port: Port, value: Value) {
  if (port === "unit" ? value !== null : typeof value !== port) {
    throw Error("invalid capability value");
  }
}

/** 等待可取消的计算。提供者忽略中止时也要结束当前等待，并接住迟到的拒绝。 */
async function pending(signal: AbortSignal, work: Promise<Value>) {
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) {
    abort();
  }
  try {
    return await Promise.race([work, cancelled.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** 只解释 prepare 固定的树。返回初始结果后，持续订阅仍由 Cordis 持有，直到显式结束。 */
export function mountExpression(
  ctx: Context,
  tree: Expression,
  contract: Contract,
  catalog: ReadonlyMap<string, Binding>,
  input: Value,
  grant: Grant,
  quarantine: () => void,
) {
  validate(contract.input, input);
  const owner = ctx.fiber.signal;
  const lifetime = AbortSignal.any([owner, grant.signal]);
  lifetime.throwIfAborted();

  const root = new Scope(lifetime);
  const done = Promise.withResolvers<Completion>();
  let reason: Completion["reason"] = "disposed";
  let cleanup: Cleanup = "released";

  /** 清理失败时封存当前绑定，其他资源仍由 DisposableStack 逐项释放。 */
  function release(action: () => void) {
    try {
      action();
    } catch {
      cleanup = "quarantined";
      quarantine();
      if (!root.signal.aborted) {
        fail();
      }
    }
  }

  /** 提供者可能在获取资源时同步触发撤权，已返回的释放动作仍要执行。 */
  function own(scope: Scope, action: Release) {
    if (scope.signal.aborted) {
      release(action);
      scope.signal.throwIfAborted();
    }
    scope.defer(action);
  }

  const dispose = ctx.effect(() => () => {
    lifetime.removeEventListener("abort", stop);
    release(() => root.close());
    // 若获取资源的调用尚未返回，等上述同步补偿结束再报告清理状态。
    const stopped = reason;
    queueMicrotask(() => done.resolve({ reason: stopped, cleanup }));
  });

  function stop() {
    reason = grant.signal.aborted ? "revoked" : "disposed";
    dispose();
  }

  function fail() {
    reason = "failed";
    dispose();
  }

  /** 授权只对当前叶子、输入和实例有效。提供者返回后再次核对。 */
  function authorize(scope: Scope, id: string, value: Value) {
    scope.signal.throwIfAborted();
    const binding = catalog.get(id)!;
    if (grant.allows(binding.requirement, value) !== true) {
      throw Error("denied");
    }
    scope.signal.throwIfAborted();
    return binding.provider;
  }

  /** 先订阅再读取当前状态。重复通知不重复挂载，重新进入时不能沿用旧分支。 */
  async function during(parent: Scope, condition: Watch, body: Expression, value: Value) {
    const watch = authorize(parent, condition.id, null);
    if (watch.op !== "watch") {
      throw Error("invalid signal");
    }
    let active: Scope | undefined;

    const refresh = async () => {
      if (parent.signal.aborted) {
        return;
      }
      authorize(parent, condition.id, null);
      const enabled = watch.read();
      validate("boolean", enabled);
      if (!enabled) {
        const old = active;
        active = undefined;
        if (old) {
          release(() => old.close());
        }
        return;
      }
      if (active || parent.signal.aborted) {
        return;
      }

      const child = new Scope(parent.signal);
      active = child;
      try {
        await evaluate(child, body, value);
      } catch (error) {
        // 条件结束引起的取消只属于这一段，迟到失败不能停止下一段。
        if (!child.signal.aborted) {
          throw error;
        }
      }
    };

    parent.defer(() => {
      active?.close();
    });
    // 有的来源订阅时立即通知。统一在取得释放动作后读取初值，避免重复进入。
    let subscribed = false;
    own(
      parent,
      watch.subscribe(() => {
        if (subscribed) {
          void refresh().catch(fail);
        }
      }),
    );
    subscribed = true;
    await refresh();
    return null;
  }

  /** compose 传递上一步结果，sequence 保留原输入，choose 只进入命中的分支。 */
  async function evaluate(scope: Scope, node: Expression, value: Value): Promise<Value> {
    scope.signal.throwIfAborted();
    switch (node.op) {
      case "define":
        return evaluate(scope, node.body, value);
      case "compose":
      case "sequence": {
        const first = await evaluate(scope, node.first, value);
        return evaluate(scope, node.then, node.op === "compose" ? first : value);
      }
      case "choose": {
        const yes = await evaluate(scope, node.test, value);
        return evaluate(scope, yes ? node.yes : node.no, value);
      }
      case "during":
        return during(scope, node.condition, node.body, value);
      case "constrain":
      case "call": {
        const provider = authorize(scope, node.id, value);
        if (provider.op === "constrain") {
          own(scope, provider.acquire());
          return null;
        }
        if (provider.op !== "call") {
          throw Error("invalid call");
        }

        const work = provider.run(value, scope.signal);
        const result = await pending(scope.signal, Promise.resolve(work));
        authorize(scope, node.id, value);
        validate(provider.output, result);
        return result;
      }
    }
  }

  lifetime.addEventListener("abort", stop, { once: true });
  const result = evaluate(root, tree, input).then((value) => {
    root.signal.throwIfAborted();
    return value;
  });
  void result.catch(fail);
  return Object.freeze({ result, dispose, done: done.promise, signal: root.signal });
}
