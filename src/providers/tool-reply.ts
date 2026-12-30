import { ChatError, isProposedQuery, type ToolOptions, type ToolProposal } from "../chat/contracts";

type NativeProtocol = "messages" | "deepseek";

/** 只声明本轮候选工具。省略强制选择，普通问题仍由同一轮模型直接回答。 */
export function modelTools(protocol: NativeProtocol, options: ToolOptions) {
  const tools = [];
  if (options.screen) {
    tools.push({
      name: "screen_once",
      description:
        "仅当用户需要识别当前桌面上可见的内容且没有提供图片时，提议截取主屏一次。不要猜测屏幕内容。用户仍须单独确认。",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    });
  }
  if (options.search) {
    tools.push({
      name: "research",
      description:
        "当答案需要核实外部资料且适合使用" +
        options.search +
        "时，结合上下文拟定简短的公开检索词，等待用户确认。不得包含私人信息。普通问答或用户要求不检索时直接回答。",
      parameters: {
        type: "object",
        properties: { query: { type: "string", minLength: 1, maxLength: 300 } },
        required: ["query"],
        additionalProperties: false,
      },
    });
  }
  return tools.map(({ name, description, parameters }) =>
    protocol === "messages"
      ? { name, description, input_schema: parameters }
      : { type: "function", function: { name, description, parameters } },
  );
}

/** 校验失败时不带出上游响应、参数或内部错误。 */
function check(valid: unknown): asserts valid {
  if (!valid) {
    throw new ChatError("模型返回的工具请求无效，未执行操作。");
  }
}

function record(value: unknown): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

/** 两种协议按各自的流终止标记收口。工具参数在终止前均属未确认数据。 */
export async function* readToolReply(
  protocol: NativeProtocol,
  stream: AsyncIterable<string>,
  signal: AbortSignal,
  options: ToolOptions,
): AsyncGenerator<string | ToolProposal> {
  let textStarted = false;
  let toolIndex: number | undefined;
  let blockClosed = false;
  let finished = false;
  let args = "";
  let tool: ToolProposal["tool"] | undefined;

  /** 只接受本轮声明的名称，不能借检索入口请求已停用的屏幕工具。 */
  function select(name: unknown) {
    if (name === "screen_once" && options.screen) {
      tool = "screen.once";
    } else {
      check(name === "research" && options.search);
      tool = "research";
    }
  }

  function append(value: unknown) {
    check(
      typeof value === "string" && args.length + value.length <= (tool === "research" ? 2048 : 128),
    );
    args += value;
  }

  /** 只在完整结束后解析参数。解析错误可能带原始内容，不向页面转发。 */
  function proposal(): ToolProposal {
    check(finished);
    if (tool === "screen.once") {
      check((protocol === "messages" && !args) || /^\s*\{\s*\}\s*$/.test(args));
      return { tool };
    }
    check(tool === "research");
    let input: unknown;
    try {
      input = JSON.parse(args);
    } catch {
      throw new ChatError("检索词格式无效，未发起检索。");
    }
    const data = record(input);
    check(Object.keys(data).length === 1 && isProposedQuery(data.query));
    return { tool, query: data.query.trim() };
  }

  /** Messages 的工具块必须独占一个索引，先结束参数块，再核对整轮结束原因。 */
  function messages(event: Record<string, unknown>) {
    const { type, index } = event;
    check(type !== "error");
    if (type === "ping" || type === "message_start") {
      return;
    }
    check(!finished);
    if (type === "content_block_start") {
      const block = record(event.content_block);
      check(toolIndex === undefined);
      if (block.type === "tool_use") {
        check(!textStarted);
        select(block.name);
        check(Object.keys(block).every((key) => ["type", "id", "name", "input"].includes(key)));
        check(typeof index === "number" && Number.isSafeInteger(index) && index >= 0);
        const input = record(block.input);
        if (Object.keys(input).length) {
          check(tool === "research");
          append(JSON.stringify(input));
        }
        toolIndex = index;
      } else if (block.type === "text") {
        return block.text;
      }
    }
    if (type === "content_block_delta") {
      const delta = record(event.delta);
      if (delta.type === "input_json_delta") {
        check(toolIndex !== undefined && index === toolIndex && !blockClosed);
        append(delta.partial_json);
      } else if (delta.type === "text_delta") {
        return delta.text;
      }
    }
    if (type === "content_block_stop" && toolIndex !== undefined) {
      check(index === toolIndex && !blockClosed);
      blockClosed = true;
    }
    if (type === "message_delta") {
      const reason = record(event.delta).stop_reason;
      if (toolIndex === undefined && reason === "max_tokens") {
        throw new ChatError("达到输出上限，未完整回答。请提高上限或缩小提问范围。");
      }
      check(
        toolIndex === undefined
          ? reason === "end_turn" || reason === "stop_sequence"
          : blockClosed && reason === "tool_use",
      );
      finished = true;
    }
  }

  /** DeepSeek 首个工具分片给出名称，后续只允许同一调用继续补充参数。 */
  function deepseek(event: Record<string, unknown>) {
    check(!event.error && Array.isArray(event.choices));
    // 用量统计可以在 finish_reason 和 [DONE] 之间单独抵达。
    if (!event.choices.length) {
      return;
    }
    check(!finished && event.choices.length === 1);
    const choice = record(event.choices[0]);
    check(choice.index === undefined || choice.index === 0);
    const delta = record(choice.delta ?? {});
    if (delta.tool_calls != null) {
      check(!textStarted && Array.isArray(delta.tool_calls) && delta.tool_calls.length === 1);
      const call = record(delta.tool_calls[0]);
      check(call.index === 0 && (call.type === undefined || call.type === "function"));
      check(Object.keys(call).every((key) => ["type", "id", "index", "function"].includes(key)));
      const fn = record(call.function);
      check(Object.keys(fn).every((key) => key === "name" || key === "arguments"));
      if (toolIndex === undefined) {
        select(fn.name);
        toolIndex = 0;
      } else {
        check(!call.id && !fn.name);
      }
      if (fn.arguments !== undefined) {
        append(fn.arguments);
      }
    }
    if (toolIndex === undefined && choice.finish_reason === "length") {
      throw new ChatError("达到输出上限，未完整回答。请提高上限或缩小提问范围。");
    }
    if (choice.finish_reason != null) {
      check(choice.finish_reason === (toolIndex === undefined ? "stop" : "tool_calls"));
      finished = true;
    }
    return delta.content;
  }

  for await (const raw of stream) {
    signal.throwIfAborted();
    const data = raw.trim();
    if (!data) {
      continue;
    }
    let event: Record<string, unknown> | undefined;
    if (data !== "[DONE]") {
      try {
        event = record(JSON.parse(data));
      } catch {
        throw new ChatError("模型返回了无效数据，请重试。");
      }
    }

    const done = protocol === "messages" ? event?.type === "message_stop" : !event;
    if (done) {
      if (toolIndex !== undefined) {
        yield proposal();
      }
      return;
    }

    check(event);
    const text = protocol === "messages" ? messages(event) : deepseek(event);
    if (text != null && text !== "") {
      check(toolIndex === undefined && typeof text === "string");
      textStarted = true;
      yield text;
    }
  }
  throw new ChatError("回答意外中断，请重试。");
}
