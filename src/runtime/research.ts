import { ChatError, type SearchPort } from "../chat/contracts";

/** 每次批准只允许调用已绑定的一个提供者一次。取消或超时后不能继续提交给模型。 */
export async function lookup(port: SearchPort, query: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!query.trim() || query.length > 300) {
    throw new ChatError("请用 1 到 300 个字符描述关键词。");
  }

  const results = await port.search(query.trim(), signal);
  signal.throwIfAborted();
  if (!results.length) {
    throw new ChatError("没有查到相关资料，请换一组关键词。");
  }
  return results.slice(0, 5);
}
