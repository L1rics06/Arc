import type { Permission, Plan } from "../contracts";

export type Reason =
  "cancelled" | "revoked" | "expired" | "stopped" | "failed" | "timeout" | "isolated";
export type Cleanup = "released" | "quarantined";
export type Outcome = "proposed" | "discarded" | "proposal-failed";

type Action = Reason | Cleanup | Outcome | "denied" | "loading" | "mounted";
type Event = Readonly<Plan & { generation: number; action: Action; time: number }>;

interface Entry {
  readonly generation: number;
  readonly plan: Plan;
  readonly permissions: readonly Permission[];
  readonly expiresAt?: number;
  status: "loading" | "running" | "stopping" | "finished" | "denied";
  reason?: Reason;
  cleanup?: Cleanup;
  lastOutcome?: Outcome;
  inFlight: number;
}

/** 按实例代次维护任务状态和有容量上限的事件历史。 */
export class Tasks {
  private readonly entries = new Map<number, Entry>();
  private readonly finished: number[] = [];
  private readonly events: Event[] = [];
  private serial = 0;

  /** 每次启动尝试都分配新代次，拒绝的请求也可按代次追溯。 */
  begin(plan: Plan, permissions: readonly Permission[] = [], expiresAt?: number) {
    const generation = ++this.serial;
    const entry: Entry = {
      generation,
      plan,
      permissions: Object.freeze([...permissions]),
      expiresAt,
      status: expiresAt === undefined ? "denied" : "loading",
      inFlight: 0,
    };

    this.entries.set(generation, entry);
    this.record(generation, expiresAt === undefined ? "denied" : "loading");
    return generation;
  }

  /** 分开记录单次处理结果、停止原因和清理结果，避免后一次更新覆盖前一次失败。 */
  record(generation: number, action: Action) {
    const entry = this.entries.get(generation);
    if (!entry || entry.status === "finished") {
      return;
    }

    switch (action) {
      case "loading":
        break;
      case "mounted":
        entry.status = "running";
        break;

      case "proposed":
      case "discarded":
      case "proposal-failed":
        entry.lastOutcome = action;
        break;

      case "released":
      case "quarantined":
        entry.status = "finished";
        entry.cleanup = action;
        break;

      case "denied":
        break;
      default:
        entry.status = "stopping";
        entry.reason = action;
    }

    this.events.push(Object.freeze({ ...entry.plan, generation, action, time: Date.now() }));
    if (this.events.length > 512) {
      this.events.shift();
    }

    // 只淘汰已结束的记录，长时间运行的任务必须始终可查、可取消。
    if (entry.status === "finished" || entry.status === "denied") {
      this.finished.push(generation);
      if (this.finished.length > 128) {
        this.entries.delete(this.finished.shift()!);
      }
    }
  }

  pending(generation: number, delta: 1 | -1) {
    const entry = this.entries.get(generation);
    if (entry) {
      entry.inFlight += delta;
    }
  }

  inspect(generation: number) {
    const entry = this.entries.get(generation);
    return entry && Object.freeze({ ...entry });
  }

  list(project?: string) {
    return [...this.entries.values()]
      .filter((e) => project === undefined || e.plan.project === project)
      .map((e) => Object.freeze({ ...e }));
  }

  history() {
    return [...this.events];
  }
}
