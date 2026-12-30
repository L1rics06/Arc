import type { HarnessSettings } from "./harness";

export type Protocol = "messages" | "openai" | "deepseek";

export interface Source {
  readonly title: string;
  readonly url: string;
}

export interface SearchPort {
  readonly name: string;
  search(query: string, signal: AbortSignal): Promise<readonly (Source & { excerpt: string })[]>;
}

export interface ChatMessage {
  readonly sources?: readonly Source[];
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly image?: string;
}

/** 本轮可供模型提议的工具。实际执行仍需宿主消费用户确认。 */
export type ToolOptions = { readonly screen: boolean; readonly search?: string };
export type ToolProposal = { tool: "screen.once" } | { tool: "research"; query: string };

/** 模型给出的关键词须能在确认框内原样核对，拒绝控制字符和不可见的方向控制符。 */
export function isProposedQuery(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !!value.trim() &&
    value.length <= 300 &&
    !/[\p{Cc}\p{Cf}]/u.test(value)
  );
}

/** 调用方只看见发送目的地，凭据由宿主适配器持有。 */
export interface Model {
  readonly target: string;
  readonly binding?: string;
  readonly textOnly?: boolean;
  /** 只向支持原生工具的连接提供本轮可选项，返回值本身没有执行权限。 */
  respond?(
    messages: readonly ChatMessage[],
    signal: AbortSignal,
    system?: string,
    maxTokens?: number,
    tools?: ToolOptions,
  ): AsyncIterable<string | ToolProposal>;
  generate(
    messages: readonly ChatMessage[],
    signal: AbortSignal,
    system?: string,
    maxTokens?: number,
  ): AsyncIterable<string>;
}

/** 只允许把已脱敏的业务提示传到面板。 */
export class ChatError extends Error {}

/** 宿主交给会话的单次看屏入口，卸载后旧实例立即失效。 */
export interface ScreenPort {
  readonly generation: number;
  readonly signal: AbortSignal;
  capture(signal: AbortSignal): Promise<string | undefined>;
}

export interface SessionView {
  sequence: number;
  conversation?: number;
  storageIssue?: string;
  conversations?: readonly { id: number; title: string; target: string; unavailable?: boolean }[];
  searchProvider?: string;
  searchRequest?: { id: number; query: string };
  target: string;
  history: readonly ChatMessage[];
  draft: string;
  image?: string;
  background: boolean;
  screenAvailable?: boolean;
  screenRequest?: { id: number; question: string };
  preview?: {
    id: number;
    messages: readonly ChatMessage[];
    system?: string;
    screen?: boolean;
    settings?: HarnessSettings;
  };
  running?: { id: number; question: string; answer: string };
  status: string;
}
