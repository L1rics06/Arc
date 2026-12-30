import { expect, test } from "bun:test";
import { ChatError, type ChatMessage } from "../src/chat/contracts";
import { configuredModel, connect, deepseek } from "../src/providers/model";

const ask: readonly ChatMessage[] = [{ role: "user", text: "屏幕里有什么？" }];
const signal = new AbortController().signal;
const end = { type: "message_stop" };
const done = "[DONE]";
const start = {
  type: "content_block_start",
  index: 0,
  content_block: { type: "tool_use", id: "one", name: "screen_once", input: {} },
};
const close = { type: "content_block_stop", index: 0 };
const stop = { type: "message_delta", delta: { stop_reason: "tool_use" } };
const option = { name: "screen_once", arguments: "{}" };

function piece(partial: string) {
  return {
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: partial },
  };
}

function choice(delta: object, reason?: string) {
  return { choices: [{ index: 0, delta, finish_reason: reason }] };
}

function call(fn: object, index = 0) {
  return choice({ tool_calls: [{ index, function: fn }] });
}

const finish = choice({}, "tool_calls");

test("两种协议接收检索词分片，停用看屏时只声明检索", async () => {
  const options = { screen: false, search: "合成论文库" };
  const block = { ...start, content_block: { ...start.content_block, name: "research" } };
  const glm = fixture("messages", [block, piece('{"query":'), piece('"测试"}'), close, stop, end]);
  const flash = fixture("deepseek", [
    call({ name: "research", arguments: '{"query":' }),
    call({ arguments: '"测试"}' }),
    finish,
    done,
  ]);

  for (const { model, bodies } of [glm, flash]) {
    const reply = await Array.fromAsync(model.respond!(ask, signal, undefined, undefined, options));
    expect(reply).toEqual([{ tool: "research", query: "测试" }]);
    expect(JSON.stringify(bodies[0])).toContain("research");
    expect(JSON.stringify(bodies[0])).not.toContain("screen_once");
  }
});

test("检索不能夹带附加字段、隐藏字符、超长词或未声明的工具", async () => {
  const options = { screen: false, search: "合成论文库" };
  for (const input of [
    {},
    { query: " " },
    { query: "词", url: "x" },
    { query: "a\u202eb" },
    { query: "x".repeat(301) },
  ]) {
    const { model } = fixture("deepseek", [
      call({ name: "research", arguments: JSON.stringify(input) }),
      finish,
      done,
    ]);
    await expect(
      Array.fromAsync(model.respond!(ask, signal, undefined, undefined, options)),
    ).rejects.toBeInstanceOf(ChatError);
  }

  const screen = fixture("messages", [start, close, stop, end]);
  await expect(
    Array.fromAsync(screen.model.respond!(ask, signal, undefined, undefined, options)),
  ).rejects.toBeInstanceOf(ChatError);
  const search = fixture("deepseek", [
    call({ name: "research", arguments: '{"query":"测试"}' }),
    finish,
    done,
  ]);
  await expect(Array.fromAsync(search.model.respond!(ask, signal))).rejects.toBeInstanceOf(
    ChatError,
  );
});

function messages(text: string) {
  return { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } };
}

/** 只用内存中的 SSE 响应，记录请求次数和声明的工具。 */
function fixture(protocol: "messages" | "deepseek", events: unknown[]) {
  const bodies: object[] = [];
  const transport = async (_url: URL, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    const body = events.map((item) => {
      const data = typeof item === "string" ? item : JSON.stringify(item);
      return "data: " + data + "\n\n";
    });
    return new Response(body.join(""));
  };
  const model =
    protocol === "deepseek"
      ? deepseek("fixture", "deepseek-flash", transport)
      : connect(
          {
            endpoint: "https://example.invalid/v1/messages",
            model: "glm-5.3-flash",
            token: "fixture",
            protocol,
            screen: true,
          },
          transport,
        );
  return { model, bodies };
}

test("两种预设只声明可选工具，普通文本仍逐段返回，不会把文本解释为工具", async () => {
  const literal = '{"tool":"screen.once"}';
  const glm = fixture("messages", [messages("回答"), messages(literal), end]);
  const flash = fixture("deepseek", [
    choice({ content: "回答" }),
    choice({ content: literal }, "stop"),
    done,
  ]);

  for (const { model, bodies } of [glm, flash]) {
    const parts = await Array.fromAsync(model.respond!(ask, signal, "桌面语气"));

    expect(parts).toEqual(["回答", literal]);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toHaveProperty("tool_choice");
    expect(bodies[0]).toHaveProperty("tools");
  }
  expect(glm.bodies[0]).toMatchObject({ system: "桌面语气", messages: [{ role: "user" }] });
  expect(flash.bodies[0]).toMatchObject({
    messages: [{ role: "system", content: "桌面语气" }, { role: "user" }],
  });
});

test("Messages 的零参数调用可在开头完整给出，也可经多段增量传递", async () => {
  for (const args of [[], [piece("{"), piece("}")]]) {
    const { model, bodies } = fixture("messages", [start, ...args, close, stop, end]);

    const result = await Array.fromAsync(model.respond!(ask, signal));

    expect(result).toEqual([{ tool: "screen.once" }]);
    expect(bodies[0]).toMatchObject({ tools: [{ name: "screen_once" }] });
  }
});

test("Messages 拒绝混合文字、重复或非法调用、截断和异常终结", async () => {
  const unknown = { ...start, content_block: { ...start.content_block, name: "other" } };
  const extra = { ...start, content_block: { ...start.content_block, input: { save: true } } };
  const invalid = [
    [{ ...start, content_block: { ...start.content_block, extra: true } }, close, stop, end],
    [messages("文字"), start, close, stop, end],
    [start, messages("文字"), close, stop, end],
    [unknown, close, stop, end],
    [extra, piece("{}"), close, stop, end],
    [start, piece('{"file":true}'), close, stop, end],
    [start, { ...piece("{}"), index: 1 }, close, stop, end],
    [start, close, start, close, stop, end],
    [start, close, stop],
    [start, stop, end],
    [start, close, end],
    [start, close, { type: "message_delta", delta: { stop_reason: "max_tokens" } }, end],
    [start, close, stop, { type: "error" }, end],
  ];

  for (const events of invalid) {
    const { model } = fixture("messages", events);
    await expect(Array.fromAsync(model.respond!(ask, signal))).rejects.toBeInstanceOf(ChatError);
  }
});

test("DeepSeek Flash 合并参数增量，允许完成标记后的用量统计", async () => {
  const { model, bodies } = fixture("deepseek", [
    call({ name: "screen_once", arguments: "{" }),
    call({ arguments: "}" }),
    finish,
    { choices: [], usage: { total_tokens: 100 } },
    done,
  ]);

  const result = await Array.fromAsync(model.respond!(ask, signal));

  expect(result).toEqual([{ tool: "screen.once" }]);
  expect(bodies[0]).toMatchObject({
    tools: [{ type: "function", function: { name: "screen_once" } }],
  });
});

test("DeepSeek Flash 拒绝错误结束、夹带内容、异常参数和并行调用", async () => {
  const action = call(option);
  const invalid = [
    [action, finish],
    [action, done],
    [action, choice({}, "stop"), done],
    [action, choice({}, "length"), done],
    [action, finish, action, done],
    [action, choice({ content: "额外内容" }, "tool_calls"), done],
    [call({ name: "other", arguments: "{}" }), finish, done],
    [call({ ...option, path: "test" }), finish, done],
    [call({ ...option, arguments: "{" }), finish, done],
    [call({ ...option, arguments: '{"url":"file"}' }), finish, done],
    [call(option, 1), finish, done],
    [action, action, finish, done],
    [
      choice({
        tool_calls: [
          { index: 0, function: option },
          { index: 1, function: option },
        ],
      }),
      finish,
      done,
    ],
    [action, { error: { message: "敏感内容" } }, finish, done],
  ];

  for (const events of invalid) {
    const { model } = fixture("deepseek", events);
    await expect(Array.fromAsync(model.respond!(ask, signal))).rejects.toBeInstanceOf(ChatError);
  }
});

test("已附图、普通生成和自定义连接不会另行请求工具", async () => {
  const { model, bodies } = fixture("messages", [messages("描述"), end]);
  const image = [{ role: "user", text: "图", image: "data:image/png;base64,ZmFrZQ==" }] as const;

  expect(await Array.fromAsync(model.respond!(image, signal))).toEqual(["描述"]);
  expect(await Array.fromAsync(model.generate(ask, signal))).toEqual(["描述"]);
  expect(bodies).toHaveLength(2);
  for (const body of bodies) {
    expect(body).not.toHaveProperty("tools");
  }

  const custom = configuredModel({
    ARC_ENDPOINT: "http://localhost:1234",
    ARC_MODEL: "glm-5.3-flash",
    ARC_PROTOCOL: "messages",
  });
  expect(custom?.respond).toBeUndefined();
  expect(deepseek("fixture", "deepseek-v4-pro").respond).toBeUndefined();
});

test("取消不发出看屏请求，HTTP 失败不改用第二次生成", async () => {
  const { model, bodies } = fixture("messages", [start, close, stop, end]);
  await expect(Array.fromAsync(model.respond!(ask, AbortSignal.abort()))).rejects.toThrow();
  expect(bodies).toHaveLength(0);

  let count = 0;
  const flash = deepseek("fixture", "deepseek-flash", async () => {
    count++;
    return new Response("保密", { status: 401 });
  });
  await expect(Array.fromAsync(flash.respond!(ask, signal))).rejects.toThrow("密钥无效");
  expect(count).toBe(1);
});
