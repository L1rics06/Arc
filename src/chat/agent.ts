import { ChatError, type ChatMessage, type Model } from "./contracts";

/** 首条路径只处理问答，模型输出始终是纯文本，无法触发工具。 */
export async function* answer(model: Model, messages: readonly ChatMessage[], signal: AbortSignal) {
  let length = 0;
  for await (const delta of model.generate(messages, signal)) {
    signal.throwIfAborted();
    length += delta.length;
    if (length > 32_768) {
      throw new ChatError("回答太长，请缩小提问范围后重试。");
    }
    yield delta;
  }
}
