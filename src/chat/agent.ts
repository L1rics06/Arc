import {
  ChatError,
  type ChatMessage,
  isProposedQuery,
  type Model,
  type ToolOptions,
  type ToolProposal,
} from "./contracts";
import { shouldProposeScreen } from "./policies";

/** 单次决策只允许一个终态，工具提议交给会话等待授权。 */
export type DecideEvent =
  { kind: "delta"; text: string } | { kind: "answer" } | ({ kind: "propose" } & ToolProposal);

const maxLength = 32_768;

/** 首条路径只处理问答，模型输出始终是纯文本，无法触发工具。 */
export async function* answer(
  model: Model,
  messages: readonly ChatMessage[],
  signal: AbortSignal,
  system?: string,
  maxTokens?: number,
) {
  let length = 0;
  for await (const delta of model.generate(messages, signal, system, maxTokens)) {
    signal.throwIfAborted();
    length += delta.length;
    if (length > maxLength) {
      throw new ChatError("回答太长，请缩小提问范围后重试。");
    }
    yield delta;
  }
}

/** 适配器可替换，仍需独立核对提议与本轮开放的工具及字段。 */
function readProposal(item: ToolProposal, options: ToolOptions): ToolProposal {
  const keys = Object.keys(item);
  if (options.screen && keys.length === 1 && keys[0] === "tool" && item.tool === "screen.once") {
    return { tool: item.tool };
  }
  if (
    options.search &&
    item.tool === "research" &&
    keys.length === 2 &&
    keys.includes("tool") &&
    keys.includes("query") &&
    isProposedQuery(item.query)
  ) {
    return { tool: item.tool, query: item.query.trim() };
  }
  throw new ChatError("模型返回了无法识别的工具输出，请重试。");
}

/**
 * 单回合决策入口。本地规则命中时直接提议 screen.once（不调用模型）；
 * 未附图时，模型可以选择回答、提议看屏或提出检索词。
 * 文字逐段展示，工具提议须等流完整结束后才能交给会话。
 */
export async function* decide(
  model: Model,
  messages: readonly ChatMessage[],
  screenAvailable: boolean,
  signal: AbortSignal,
  system?: string,
  maxTokens?: number,
  searchProvider?: string,
): AsyncGenerator<DecideEvent> {
  signal.throwIfAborted();
  const question = messages.at(-1);
  const plain = question?.role === "user" && !question.image;
  const canAsk = screenAvailable && !model.textOnly && plain;
  const options: ToolOptions = Object.freeze({
    screen: canAsk,
    search: plain ? searchProvider : undefined,
  });

  // 本地规则命中时不消耗模型调用；正文里出现的“截图”等词永远不会被当成工具。
  if (canAsk && question && shouldProposeScreen(question.text, messages)) {
    yield { kind: "propose", tool: "screen.once" };
    return;
  }

  const respond = model.respond;
  if ((canAsk || options.search) && typeof respond === "function") {
    let length = 0;
    let pending: ToolProposal | undefined;
    for await (const item of respond.call(model, messages, signal, system, maxTokens, options)) {
      signal.throwIfAborted();
      if (typeof item !== "string") {
        // 文本与提议混出、重复提议都视为畸形；已流出的文本无法撤回，只能整回合报错。
        if (length > 0 || pending) {
          throw new ChatError("模型返回了冲突的工具提议，请重试。");
        }
        pending = readProposal(item, options);
        continue;
      }
      if (pending) {
        throw new ChatError("模型在工具提议后又补充了文本，请重试。");
      }
      length += item.length;
      if (length > maxLength) {
        throw new ChatError("回答太长，请缩小提问范围后重试。");
      }
      yield { kind: "delta", text: item };
    }

    // 流完整结束才确认提议，半途截断或提前抛错都不会让提议生效。
    if (pending) {
      yield { kind: "propose", ...pending };
      return;
    }
    yield { kind: "answer" };
    return;
  }

  for await (const delta of answer(model, messages, signal, system, maxTokens)) {
    yield { kind: "delta", text: delta };
  }
  yield { kind: "answer" };
}
