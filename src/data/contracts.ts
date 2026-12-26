/** 所有时间均为 Unix 毫秒。宿主在确认预览前完成时区解析。 */
export interface ScheduleInput {
  readonly title: string;
  readonly startsAt: number;
  readonly remindBeforeMinutes: number | null;
}

export interface Schedule extends ScheduleInput {
  readonly id: string;
  readonly revision: number;
  readonly status: "active" | "cancelled";
  readonly remindAt: number | null;
  readonly delivery: "none" | "waiting" | "unconfirmed" | "delivered";
}

interface Operation {
  readonly id: string;
  readonly operationId: string;
}

export type Create = Operation & ScheduleInput;
export type Revision = Operation & { readonly expectedRevision: number };
export type Update = Revision & ScheduleInput;
export type Resolution = Revision & {
  readonly claimId: string;
  readonly outcome: "delivered" | "not-delivered";
};

/** 传给受信宿主的完整写入请求。数据层只执行宿主认可的这一份快照。 */
export type Mutation =
  | (Create & { readonly kind: "create" })
  | (Update & { readonly kind: "update" })
  | (Revision & { readonly kind: "cancel" })
  | (Revision & { readonly kind: "claim" })
  | (Resolution & { readonly kind: "resolve" });

export type Access = "schedule.read" | "schedule.write" | "history.read" | "reminder.dispatch";

export interface DataScope {
  readonly owner: string;
  readonly project: string;
  readonly access: readonly Access[];
  readonly expiresAt: number;
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
  readonly authorize: (change: Mutation) => boolean;
}

/** 事件也是操作回执。历史只记录时间变化和操作关联，不复制标题或对话。 */
export interface Change {
  readonly id: string;
  readonly revision: number;
  readonly operationId: string;
  readonly kind: Mutation["kind"];
  readonly recordedAt: number;
  readonly startsAt: number;
  readonly remindAt: number | null;
  readonly claimId: string | null;
  readonly outcome: Resolution["outcome"] | null;
}
