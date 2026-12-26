import type { Manifest, Permission, Plan } from "../contracts";

export interface Approval {
  readonly permissions: readonly Permission[];
  readonly expiresAt: number;
  readonly signal: AbortSignal;
}

/** 回切后版本号可能相同，仍要比较路由代次以拒绝旧凭据。 */
export function samePlan(a: Plan, b: Plan) {
  return (
    a.taskId === b.taskId &&
    a.project === b.project &&
    a.intent === b.intent &&
    a.capability === b.capability &&
    a.version === b.version &&
    a.epoch === b.epoch
  );
}

/** 受信入口持有签发权，运行时只接收核验函数。 */
export function createAuthority() {
  const pending = new WeakMap<object, { plan: Plan; approval: Approval }>();

  // 复制授权时的计划和权限，保留原信号以便用户随时撤回。
  function issue(plan: Plan, approval: Approval) {
    const ticket = Object.freeze({});
    pending.set(ticket, {
      plan: { ...plan },
      approval: {
        permissions: [...approval.permissions],
        expiresAt: approval.expiresAt,
        signal: approval.signal,
      },
    });

    return ticket;
  }

  /** 核验一次性凭据。即使内容不匹配，已出示的凭据也不能再次尝试。 */
  function consume(ticket: object, plan: Plan, manifest: Manifest) {
    const grant = pending.get(ticket);
    pending.delete(ticket);

    if (!grant || !samePlan(grant.plan, plan)) {
      throw Error("denied");
    }

    const { permissions, expiresAt, signal } = grant.approval;
    if (
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= Date.now() ||
      signal.aborted ||
      !manifest.permissions.every((p) => permissions.includes(p))
    ) {
      throw Error("denied");
    }

    return grant.approval;
  }

  return { issue, consume };
}
