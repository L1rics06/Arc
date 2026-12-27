export type Permission = "meeting.read" | "draft.propose";

export interface ToolView {
  readonly id: string;
  readonly label: string;
  readonly icon: "crop";
}

/** 只返回待预览的选区，工具拿不到会话、模型或授权入口。 */
export interface SelectionTool extends ToolView {
  select(signal: AbortSignal): Promise<string | undefined>;
}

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

/** 计划固定能力版本和路由代次，供运行时核对用户确认时看到的选择。 */
export interface Plan extends Request {
  readonly capability: string;
  readonly version: number;
  // 每次换版都递增，包括切回先前的版本。
  readonly epoch: number;
}

export interface Meeting {
  readonly id: string;
  // 同一会议的来源修订号，独立于插件版本。
  readonly revision: number;
  readonly title: string;
  readonly startsAt: string;
}

export type Proposal = Pick<Meeting, "title" | "startsAt">;
export type Handler = (meeting: Meeting) => Proposal | Promise<Proposal>;

/** 插件只能登记当前任务的处理器和清理动作，授权与存储由宿主持有。 */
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
