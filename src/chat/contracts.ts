export type Protocol = "messages" | "openai" | "deepseek";

export interface ChatMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly image?: string;
}

/** 调用方只看见发送目的地，凭据由宿主适配器持有。 */
export interface Model {
  readonly target: string;
  readonly textOnly?: boolean;
  generate(messages: readonly ChatMessage[], signal: AbortSignal): AsyncIterable<string>;
}

/** 只允许把已脱敏的业务提示传到面板。 */
export class ChatError extends Error {}

export interface SessionView {
  sequence: number;
  target: string;
  history: readonly ChatMessage[];
  draft: string;
  image?: string;
  background: boolean;
  preview?: { id: number; messages: readonly ChatMessage[] };
  running?: { id: number; question: string; answer: string };
  status: string;
}
