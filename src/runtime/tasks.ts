import type { Permission, Plan } from "../contracts";

export type Reason = "cancelled" | "revoked" | "expired" | "stopped" | "failed" | "timeout" | "isolated";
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

// 任务按实例代次管理。终态和事件分别限量，活动实例始终可查、可取消。
export class Tasks {
  private readonly entries = new Map<number, Entry>();
  private readonly finished: number[] = [];
  private readonly events: Event[] = [];
  private serial = 0;

  begin(plan: Plan, permissions: readonly Permission[] = [], expiresAt?: number) {
    const generation = ++this.serial;
    const entry: Entry = {
      generation, plan, permissions: Object.freeze([...permissions]), expiresAt,
      status: expiresAt === undefined ? "denied" : "loading", inFlight: 0,
    };
    this.entries.set(generation, entry);
    this.record(generation, expiresAt === undefined ? "denied" : "loading");
    return generation;
  }

  record(generation: number, action: Action) {
    const entry = this.entries.get(generation);
    if (!entry || entry.status === "finished") return;
    switch (action) {
      case "loading": break;
      case "mounted": entry.status = "running"; break;
      case "proposed": case "discarded": case "proposal-failed":
        entry.lastOutcome = action;
        break;
      case "released": case "quarantined":
        entry.status = "finished";
        entry.cleanup = action;
        break;
      case "denied": break;
      default:
        entry.status = "stopping";
        entry.reason = action;
    }
    this.events.push(Object.freeze({ ...entry.plan, generation, action, time: Date.now() }));
    if (this.events.length > 512) this.events.shift();
    if (entry.status === "finished" || entry.status === "denied") {
      this.finished.push(generation);
      if (this.finished.length > 128) this.entries.delete(this.finished.shift()!);
    }
  }

  pending(generation: number, delta: 1 | -1) {
    const entry = this.entries.get(generation);
    if (entry) entry.inFlight += delta;
  }

  inspect(generation: number) {
    const entry = this.entries.get(generation);
    return entry && Object.freeze({ ...entry });
  }

  list(project?: string) {
    return [...this.entries.values()].filter(e => project === undefined || e.plan.project === project)
      .map(e => Object.freeze({ ...e }));
  }

  history() { return [...this.events]; }
}
