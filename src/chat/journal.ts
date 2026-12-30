import type { ChatMessage, Source } from "./contracts";

/** 跨进程恢复只包含用户可见的完整问答，模型连接由宿主重新绑定。 */
export interface SavedConversation {
  id: number;
  target: string;
  binding: string;
  history: readonly ChatMessage[];
}

export type JournalEvent =
  | { kind: "select"; id: number | null }
  | { kind: "remove"; id: number }
  | {
      kind: "append";
      id: number;
      binding: string;
      target: string;
      question: string;
      answer: string;
      sources?: readonly Source[];
    };

/** 限定存储的读写契约。以后可派生独立的只读复核接口，当前不向策略暴露日志。 */
export interface ConversationJournal {
  load(): { active: number | null; conversations: SavedConversation[] };
  commit(event: JournalEvent): void;
  close(): void;
}
