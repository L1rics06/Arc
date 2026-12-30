import { ChatError, type ChatMessage, type Protocol } from "../chat/contracts";

// 事件解码结果：text 为增量文本，done 表示真正结束，二者皆无则返回空对象
type Event = { text?: string; done?: boolean };

function asObject(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function strField(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key];
  return typeof value === "string" ? value : undefined;
}

/** 解析失败时丢弃原始响应，避免模型内容进入异常。 */
function parseSse(data: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data) as unknown;
  } catch {
    throw new Error("上游返回了无法解析的数据");
  }
  const obj = asObject(parsed);
  if (obj === undefined) {
    throw new Error("上游返回了无法解析的数据");
  }
  return obj;
}

/** Messages 协议将图片类型和 Base64 内容拆开传递。 */
function anthropicContent(m: ChatMessage): unknown {
  if (m.image === undefined) {
    return m.text;
  }

  const data = m.image.slice("data:image/png;base64,".length);
  return [
    { type: "image", source: { type: "base64", media_type: "image/png", data } },
    { type: "text", text: m.text },
  ];
}

/** Chat Completions 的图片字段需要完整的 data URL。 */
function openaiContent(m: ChatMessage): unknown {
  if (m.image === undefined) {
    return m.text;
  }
  return [
    { type: "text", text: m.text },
    { type: "image_url", image_url: { url: m.image } },
  ];
}

/** 构造已确认的多模态请求。 */
export function requestBody(
  protocol: Protocol,
  model: string,
  messages: readonly ChatMessage[],
  system?: string,
  maxTokens = 2048,
): object {
  const toContent = protocol === "messages" ? anthropicContent : openaiContent;
  const turns = messages.map((m) => ({ role: m.role, content: toContent(m) }));
  return {
    model,
    max_tokens: maxTokens,
    stream: true,
    // 桌面短问默认直接回答，避免推理阶段耗尽本轮输出预算。
    ...(protocol === "deepseek" ? { thinking: { type: "disabled" } } : {}),
    ...(protocol === "messages" && system ? { system } : {}),
    messages:
      protocol !== "messages" && system ? [{ role: "system", content: system }, ...turns] : turns,
  };
}

/** 仅返回可展示的文字与终止标记，过滤推理与元数据。 */
export function decodeEvent(protocol: Protocol, data: string): Event {
  const payload = data.trim();
  // 空载荷、SSE 注释与 keep-alive 心跳一律跳过
  if (payload.length === 0) {
    return {};
  }
  // OpenAI 的结束哨兵是字面量 [DONE]，必须先于 JSON 解析处理
  if (protocol !== "messages" && payload === "[DONE]") {
    return { done: true };
  }
  const obj = parseSse(payload);
  const isAnthropic = protocol === "messages";
  // Anthropic 错误事件带 type=error，OpenAI 则在流中夹带 error 对象
  const failed = isAnthropic
    ? strField(obj, "type") === "error"
    : asObject(obj.error) !== undefined;
  if (failed) {
    // 只抛泛化信息，避免把响应体泄漏进异常
    throw new Error("上游返回了协议错误");
  }
  if (isAnthropic) {
    // 只有 message_stop 是真正结束，message_delta 的 stop_reason 不算
    if (obj.type === "message_delta" && asObject(obj.delta)?.stop_reason === "max_tokens") {
      throw new ChatError("达到输出上限，未完整回答。请提高上限或缩小提问范围。");
    }
    if (obj.type === "message_stop") {
      return { done: true };
    }
    if (obj.type !== "content_block_delta") {
      return {};
    }

    const delta = asObject(obj.delta) ?? {};
    // thinking_delta 等推理增量因 type 不匹配而被忽略
    const text = strField(delta, "type") === "text_delta" ? strField(delta, "text") : undefined;
    return text !== undefined && text.length > 0 ? { text } : {};
  }
  // choices 可能缺失或为空数组，越界与形状不符统一回落成 undefined
  const choices = Array.isArray(obj.choices) ? (obj.choices as unknown[]) : [];
  const choice = asObject(choices[0]);
  if (choice?.finish_reason === "length") {
    throw new ChatError("达到输出上限，未完整回答。请提高上限或缩小提问范围。");
  }
  if (protocol === "deepseek" && choice?.finish_reason && choice.finish_reason !== "stop") {
    throw new ChatError("DeepSeek 未完整回答，本轮未加入历史。");
  }
  const delta = asObject(choice?.delta);
  // reasoning_content 等推理字段不在 content 里，天然被忽略
  const text = delta === undefined ? undefined : strField(delta, "content");
  return text !== undefined && text.length > 0 ? { text } : {};
}
