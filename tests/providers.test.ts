import { expect, test } from "bun:test";
import { createSession } from "../src/chat/session";
import { configuredModel, connect, deepseek } from "../src/providers/model";
import { streamEvents } from "../src/providers/sse";
import { decodeEvent, requestBody } from "../src/providers/wire";

test("SSE 逐字节拆分中文、换行与多行事件，完整取回结尾", async () => {
  const bytes = new TextEncoder().encode(
    ": ping\r\nevent: test\r\ndata: 你好\r\ndata: 🌙\r\n\r\ndata: final",
  );
  const body = new ReadableStream({
    start(controller) {
      for (const byte of bytes) {
        controller.enqueue(Uint8Array.of(byte));
      }
      controller.close();
    },
  });
  const results = await Array.fromAsync(streamEvents(body, new AbortController().signal));
  expect(results).toEqual(["你好\n🌙", "final"]);
  expect(body.locked).toBe(false);
});

test("取消中断底层流，释放读取锁", async () => {
  let stopped = false;
  const source = new ReadableStream<Uint8Array>({
    cancel() {
      stopped = true;
    },
  });
  const controller = new AbortController();
  const pending = streamEvents(source, controller.signal).next();
  controller.abort();

  await expect(pending).rejects.toThrow();
  expect(stopped).toBe(true);
  expect(source.locked).toBe(false);
});

test("两种协议正确编码图片，跳过内部推理和元数据", () => {
  const image = "data:image/png;base64,ZmFrZQ==";
  const messages = [{ role: "user", text: "图", image }] as const;
  expect(requestBody("messages", "model", messages)).toMatchObject({
    messages: [
      { content: [{ source: { media_type: "image/png", data: "ZmFrZQ==" } }, { text: "图" }] },
    ],
  });
  expect(requestBody("openai", "model", messages)).toMatchObject({
    messages: [{ content: [{ text: "图" }, { image_url: { url: image } }] }],
  });
  expect(
    decodeEvent(
      "messages",
      '{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hidden"}}',
    ),
  ).toEqual({});
  expect(decodeEvent("openai", '{"choices":[{"delta":{"reasoning_content":"hidden"}}]}')).toEqual(
    {},
  );
  expect(decodeEvent("openai", "[DONE]")).toEqual({ done: true });
  expect(() => decodeEvent("messages", '{"type":"error"}')).toThrow();
});

test("只允许本机明文连接，拒绝凭据嵌入 URL", () => {
  for (const endpoint of [
    "http://example.invalid/v1",
    "https://test:pass@example.invalid",
    "https://example.invalid/?key=abc",
  ]) {
    expect(() =>
      connect({ endpoint, protocol: "messages", model: "fixture", token: "fixture" }),
    ).toThrow();
  }
});

test("通过本地 HTTP 返回流式文字，重定向和截断流均拒绝", async () => {
  let count = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      count++;
      const payload = await req.json();
      if (payload.model === "redirect") {
        return Response.redirect(req.url + "/redirect");
      }
      const delta =
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"测试"}}\n\n';
      const end = 'data: {"type":"message_stop"}\n\n';
      return new Response(delta + (payload.model === "ok" ? end : ""), {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  });

  try {
    const read = (model: string) => {
      const provider = connect({
        endpoint: server.url.href,
        protocol: "messages",
        model,
        token: "",
      });
      return Array.fromAsync(
        provider.generate([{ role: "user", text: "问题" }], new AbortController().signal),
      );
    };
    expect(await read("ok")).toEqual(["测试"]);
    await expect(read("truncated")).rejects.toThrow();
    await expect(read("redirect")).rejects.toThrow();
    expect(count).toBe(3);
  } finally {
    await server.stop(true);
  }
});

test("DeepSeek 预设固定目标，独立地址、缺失密钥和错误型号都不能串用凭据", () => {
  const key = "synthetic";
  expect(configuredModel({ DEEPSEEK_API_KEY: key })?.target).toBe(
    "deepseek-flash · https://api.deepseek.com",
  );
  expect(configuredModel({}, () => key)?.target).toBe("deepseek-flash · https://api.deepseek.com");
  expect(configuredModel({ ARC_PROVIDER: "deepseek" })).toBeUndefined();
  expect(
    configuredModel({ ARC_PROVIDER: "deepseek", DEEPSEEK_API_KEY: key, ARC_MODEL: "unknown" }),
  ).toBeUndefined();
  expect(
    configuredModel({
      ARC_PROVIDER: "deepseek",
      DEEPSEEK_API_KEY: key,
      ARC_ENDPOINT: "https://other.invalid",
    }),
  ).toBeUndefined();
  expect(
    configuredModel({
      DEEPSEEK_API_KEY: key,
      ARC_ENDPOINT: "https://other.invalid",
      ARC_MODEL: "other",
    }),
  ).toBeUndefined();
});

test("DeepSeek 只在确认后发送截图，流中只展示回答，追问不带原图", async () => {
  const image = "data:image/png;base64,ZmFrZQ==";
  const calls: object[] = [];
  const model = deepseek("synthetic", "deepseek-flash", async (url, init) => {
    expect(url.href).toBe("https://api.deepseek.com/chat/completions");
    expect(init.redirect).toBe("error");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer synthetic");
    calls.push(JSON.parse(String(init.body)));
    const events = [
      '{"choices":[{"delta":{"reasoning_content":"hidden"}}]}',
      '{"choices":[{"delta":{"content":"合成"}}]}',
      '{"choices":[{"delta":{"content":"回答"},"finish_reason":"stop"}]}',
      "[DONE]",
    ];
    return new Response(events.map((data) => "data: " + data + "\n\n").join(""));
  });
  const session = createSession(model);
  session.attach(image);
  const first = session.submit("图里有什么？")!;
  expect(calls).toHaveLength(0);
  expect(JSON.stringify(session.snapshot())).not.toContain("synthetic");

  await session.decide(first, true);
  expect(calls[0]).toMatchObject({
    model: "deepseek-flash",
    stream: true,
    thinking: { type: "disabled" },
    messages: [
      { role: "system", content: expect.stringContaining("你是 Arc") },
      {
        role: "user",
        content: [
          { type: "text", text: "图里有什么？" },
          { type: "image_url", image_url: { url: image } },
        ],
      },
    ],
  });
  expect(session.snapshot().history.at(-1)?.text).toBe("合成回答");

  await session.decide(session.submit("然后呢？")!, true);
  expect(calls[1]).toMatchObject({
    messages: [
      { role: "system", content: expect.stringContaining("你是 Arc") },
      { role: "user", content: "图里有什么？" },
      { role: "assistant", content: "合成回答" },
      { role: "user", content: "然后呢？" },
    ],
  });
  expect(session.useModel(deepseek("fixture", "deepseek-v4-pro"))).toBe(false);
});

test("DeepSeek 切换使旧预览失效，纯文字型号阻止图片，错误不泄漏响应体", async () => {
  let calls = 0;
  const pro = deepseek("fixture", "deepseek-v4-pro", async () => {
    calls++;
    return new Response("sensitive", { status: 401 });
  });
  const session = createSession(
    deepseek("old", "deepseek-flash", async () => {
      throw new Error("不应发送");
    }),
  );
  const old = session.submit("草稿")!;
  expect(session.useModel(pro)).toBe(true);
  await session.decide(old, true);
  expect(session.snapshot().preview).toBeUndefined();
  expect(session.snapshot().draft).toBe("草稿");

  session.attach("data:image/png;base64,ZmFrZQ==");
  expect(session.submit("图片")).toBeUndefined();
  expect(session.snapshot().status).toContain("只接收文字");
  expect(calls).toBe(0);

  session.attach();
  await session.decide(session.submit("文字")!, true);
  expect(calls).toBe(1);
  expect(session.snapshot().status).toContain("密钥无效");
  expect(session.snapshot().status).not.toContain("sensitive");
  expect(() => decodeEvent("deepseek", '{"choices":[{"finish_reason":"length"}]}')).toThrow(
    "未完整回答",
  );
});
