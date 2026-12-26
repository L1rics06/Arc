export type Permission = "meeting.read" | "draft.propose";

export interface Manifest {
  readonly id: string;
  readonly version: number;
  readonly intent: string;
  readonly permissions: readonly Permission[];
}

export interface Request {
  readonly taskId: string;
  readonly project: string;
  readonly intent: string;
}

export interface Plan extends Request {
  readonly capability: string;
  readonly version: number;
  readonly epoch: number;
}

export interface Meeting {
  readonly id: string;
  readonly revision: number;
  readonly title: string;
  readonly startsAt: string;
}

export type Proposal = Pick<Meeting, "title" | "startsAt">;
export type Handler = (meeting: Meeting) => Proposal | Promise<Proposal>;

// 受信插件的唯一入口。授权、存储、Cordis Context 和其他任务均由宿主持有。
export interface Scope {
  readonly signal: AbortSignal;
  onMeeting(handler: Handler): void;
  onDispose(release: () => void | Promise<void>): void;
}

export type Plugin = (scope: Scope) => void | Promise<void>;
export type Loaders = ReadonlyMap<string, () => Promise<Plugin>>;

export function isId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9.-]{0,63}$/.test(value);
}
