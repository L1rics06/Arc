import { expect, test } from "bun:test";
import { connect } from "../src/providers/model";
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
