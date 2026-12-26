import type { Manifest, Permission, Plan } from "../contracts";

export interface Approval {
  readonly permissions: readonly Permission[];
  readonly expiresAt: number;
  readonly signal: AbortSignal;
}

export function samePlan(a: Plan, b: Plan) {
  return a.taskId === b.taskId && a.project === b.project && a.intent === b.intent &&
    a.capability === b.capability && a.version === b.version && a.epoch === b.epoch;
}

// 受信入口生成一次性凭据。运行时只拿 consume，插件没有签发接口。
export function createAuthority() {
  const pending = new WeakMap<object, { plan: Plan; approval: Approval }>();
  function issue(plan: Plan, approval: Approval) {
    const ticket = Object.freeze({});
    pending.set(ticket, {
      plan: { ...plan },
      approval: { permissions: [...approval.permissions], expiresAt: approval.expiresAt, signal: approval.signal },
    });
    return ticket;
  }
  function consume(ticket: object, plan: Plan, manifest: Manifest) {
    const grant = pending.get(ticket);
    pending.delete(ticket);
    if (!grant || !samePlan(grant.plan, plan)) throw Error("denied");
    const { permissions, expiresAt, signal } = grant.approval;
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || signal.aborted ||
        !manifest.permissions.every(p => permissions.includes(p))) throw Error("denied");
    return grant.approval;
  }
  return { issue, consume };
}
