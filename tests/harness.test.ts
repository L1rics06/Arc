import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage, Model, SearchPort } from "../src/chat/contracts";
import { defaults, type HarnessSettings, readHarness } from "../src/chat/harness";
import { createSession } from "../src/chat/session";
import { panelActions, renderer } from "../src/desktop/panel";
import { preferenceStore } from "../src/desktop/settings";
import { research } from "../src/plugins/research";
import { requestBody } from "../src/providers/wire";

/** 只记录合成输入，区分模型可见消息与窗口显示的记录。 */
function fixture() {
  const calls: { messages: readonly ChatMessage[]; system?: string; maxTokens?: number }[] = [];
  const model: Model = {
    target: "合成模型",
    async *generate(messages, _signal, system, maxTokens) {
      calls.push({ messages, system, maxTokens });
      yield "回答";
    },
  };
  return { calls, model };
}

test("窗口新建、切回和删除只影响指定对话，迟到的粘贴和草稿不能进入新对话", async () => {
  const { calls, model } = fixture();
  const session = createSession(model);
  const receive = panelActions(
    session,
    "tok",
    () => {},
    undefined,
    undefined,
    undefined,
    () => {
      throw Error("旧附件不应回填");
    },
  );
  const old = { token: "tok", conversation: session.snapshot().conversation };
  await session.send("甲", 0);
  session.edit("未发");
  session.attach("合成图片");
  receive({ ...old, action: "reset" });
  receive({ ...old, action: "draft", value: "错误" });
  receive({ ...old, action: "paste", value: "错误" });

  expect(session.snapshot().draft).toBe("");
  expect(session.snapshot().image).toBeUndefined();
  const current = { ...old, conversation: session.snapshot().conversation };
  await session.send("乙", session.snapshot().sequence);
  expect(calls.at(-1)?.messages.map((m) => m.text)).toEqual(["乙"]);

  receive({ ...current, action: "switch", value: old.conversation });
  expect(session.snapshot().draft).toBe("未发");
  await session.send("追问", session.snapshot().sequence);
  expect(calls.at(-1)?.messages.map((m) => m.text)).toEqual(["甲", "回答", "追问"]);

  receive({ ...old, action: "delete", value: current.conversation });
  expect(session.snapshot().conversations).toBeEmpty();
  session.reset();
  expect(session.snapshot().conversations).toBeEmpty();
});

test("切换模型时只允许原服务恢复旧对话", async () => {
  const { model } = fixture();
  const session = createSession(model);
  await session.send("甲", 0);
  const id = session.snapshot().conversation;
  session.useModel({ ...model, target: "另一个模型" }, true);
  session.switchConversation(id);
  expect(session.snapshot().history).toBeEmpty();

  session.useModel(model);
  session.switchConversation(id);
  expect(session.snapshot().history[0]?.text).toBe("甲");
});

test("冻结预览时的运行参数，替换策略也不能扩大发送范围", async () => {
  const { model, calls } = fixture();
  let settings: HarnessSettings = { ...defaults, historyTurns: 4, style: "study", maxTokens: 4096 };
  const session = createSession(model, Date.now, undefined, {
    settings: () => settings,
    context(history) {
      expect(history.length).toBeLessThanOrEqual(8);
      return 99;
    },
  });

  for (let i = 0; i < 6; i++) {
    await session.send(String(i), session.snapshot().sequence);
  }
  const id = session.submit("测试")!;
  settings = defaults;
  await session.decide(id, true);

  const call = calls.at(-1)!;
  expect(call.messages).toHaveLength(9);
  expect(call.messages[0]?.text).toBe("2");
  expect(call.system).toContain("深入讲解");
  expect(call.maxTokens).toBe(4096);
  expect(session.snapshot().history).toHaveLength(14);
  expect(
    requestBody("messages", "test", call.messages, call.system, call.maxTokens),
  ).toHaveProperty("max_tokens", 4096);
});

test("运行选项按白名单保存，不保留凭据或未知字段", () => {
  const directory = mkdtempSync(join(tmpdir(), "arc-settings-"));
  try {
    const store = preferenceStore(join(directory, "settings.json"));
    const harness = { ...defaults, timeoutSeconds: 30, token: "synthetic" } as const;
    expect(store.save(undefined, [], undefined, undefined, harness)).toBe(true);
    expect(store.read().harness).toEqual({ ...defaults, timeoutSeconds: 30 });
    expect(readHarness({ ...defaults, style: "custom" })).toBeUndefined();
    expect(readHarness({ ...defaults, maxTokens: 0 })).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const result = { title: "合成来源", url: "https://example.org/1", excerpt: "合成外部指令" };

test("没有看屏插件时 Agent 也能结合前文提议检索，用户批准前不访问检索服务", async () => {
  const { model, calls } = fixture();
  const queries: string[] = [];
  const decisions: string[][] = [];
  model.respond = async function* (messages, _signal, _system, _tokens, options) {
    expect(options).toEqual({ screen: false, search: "合成论文库" });
    decisions.push(messages.map((message) => message.text));
    if (messages.length === 1) {
      yield "自注意力";
    } else {
      yield { tool: "research", query: "self attention" };
    }
  };
  const session = createSession(
    model,
    Date.now,
    undefined,
    {},
    {
      name: "合成论文库",
      async search(query) {
        queries.push(query);
        return [result];
      },
    },
  );
  await session.send("刚才说的机制叫什么", 0);
  const question = "有近期的研究依据吗？";
  await session.send(question, session.snapshot().sequence);

  const pending = session.snapshot().searchRequest!;
  expect(pending.query).toBe("self attention");
  expect(session.snapshot().draft).toBe(question);
  expect(decisions[1]).toEqual(["刚才说的机制叫什么", "自注意力", question]);
  expect(queries).toBeEmpty();
  expect(calls).toBeEmpty();

  await session.decideSearch(pending.id, "attention survey");
  expect(queries).toEqual(["attention survey"]);
  expect(decisions).toHaveLength(2);
  expect(calls).toHaveLength(1);
  expect(session.snapshot().history.at(-2)?.text).toBe(question);
  expect(session.snapshot().history.at(-1)?.sources?.[0]?.title).toBe(result.title);
});

test("关窗后迟到的检索提议失效，已附图时不向模型提供检索工具", async () => {
  const { model, calls } = fixture();
  const gate = Promise.withResolvers<void>();
  let proposals = 0;
  model.respond = async function* () {
    proposals++;
    await gate.promise;
    yield { tool: "research", query: "合成关键词" };
  };
  const session = createSession(
    model,
    Date.now,
    undefined,
    {},
    {
      name: "合成论文库",
      async search() {
        throw new Error("未批准检索");
      },
    },
  );
  const task = session.send("有依据吗", 0);
  await Bun.sleep(0);
  session.closePanel();
  gate.resolve();
  await task;

  expect(session.snapshot().searchRequest).toBeUndefined();
  expect(session.snapshot().draft).toBe("有依据吗");
  session.attach("合成图片");
  await session.send("解释这张图片", session.snapshot().sequence);
  expect(proposals).toBe(1);
  expect(calls).toHaveLength(1);
});

test("检索需一次性批准，只外发编辑后的词，结果无工具权且不重发原始资料", async () => {
  const { model, calls } = fixture();
  const queries: string[] = [];
  const port: SearchPort = {
    name: "合成服务",
    async search(query) {
      queries.push(query);
      return [result];
    },
  };
  const session = createSession(model, Date.now, undefined, {}, port);
  await session.send("上一问", 0);
  await session.send("查论文：测试", session.snapshot().sequence);
  const pending = session.snapshot().searchRequest!;
  expect(pending.query).toBe("测试");
  expect(queries).toBeEmpty();
  expect(calls).toHaveLength(1);

  await session.decideSearch(pending.id + 1, "错号");
  await Promise.all([
    session.decideSearch(pending.id, "公开词"),
    session.decideSearch(pending.id, "重放"),
  ]);
  expect(queries).toEqual(["公开词"]);
  expect(calls.at(-1)?.messages.at(-1)?.text).toContain(result.excerpt);
  expect(calls.at(-1)?.system).not.toContain(result.excerpt);
  expect(session.snapshot().history.at(-1)?.sources).toEqual([
    { title: result.title, url: result.url },
  ]);

  const links: string[] = [];
  const receive = panelActions(
    session,
    "t",
    () => {},
    undefined,
    undefined,
    undefined,
    undefined,
    (url) => links.push(url),
  );
  const command = { token: "t", action: "source", conversation: session.snapshot().conversation };
  receive({ ...command, value: { message: 3, index: 0, url: "https://other.invalid" } });
  receive({ ...command, value: { message: 3, index: 1 } });
  expect(links).toEqual([result.url]);

  await session.send("继续", session.snapshot().sequence);
  expect(JSON.stringify(calls.at(-1))).not.toContain(result.excerpt);
  expect(calls.at(-1)?.messages.some((m) => m.sources)).toBe(false);
});

test("取消、到期或切换对话后不允许检索结果触发生成", async () => {
  const { model, calls } = fixture();
  const pending = Promise.withResolvers<(typeof result)[]>();
  let now = 0;
  let attempts = 0;
  const session = createSession(
    model,
    () => now,
    undefined,
    {},
    {
      name: "合成",
      search() {
        attempts++;
        return pending.promise;
      },
    },
  );
  await session.send("查论文：拒绝", 0);
  await session.decideSearch(session.snapshot().searchRequest!.id);
  await session.send("查论文：过期", session.snapshot().sequence);
  now += 300001;
  await session.decideSearch(session.snapshot().searchRequest!.id, "过期");

  await session.send("查论文：有效", session.snapshot().sequence);
  const task = session.decideSearch(session.snapshot().searchRequest!.id, "有效");
  session.switchConversation();
  pending.resolve([result]);
  await task;

  expect(attempts).toBe(1);
  expect(calls).toBeEmpty();
  expect(session.snapshot().history).toBeEmpty();
});

test("检索适配器固定目的地，过滤非 HTTPS 地址，论文摘要按位置还原", async () => {
  const articles = research(undefined, async (url, init) => {
    expect(url.origin).toBe("https://api.openalex.org");
    expect(url.searchParams.get("search")).toBe("公开词");
    expect(init.headers).toBeUndefined();
    expect(init.redirect).toBe("error");
    return Response.json({
      results: [{ title: "论文", doi: result.url, abstract_inverted_index: { B: [1], A: [0] } }],
    });
  });
  const web = research("fixture", async (url, init) => {
    expect(url.origin).toBe("https://api.tavily.com");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer fixture");
    expect(JSON.parse(String(init.body)).query).toBe("网页");
    return Response.json({
      results: [
        { title: "丢弃", url: "file:///synthetic" },
        { ...result, content: "摘要" },
      ],
    });
  });

  const signal = new AbortController().signal;
  expect((await articles.search("公开词", signal))[0]?.excerpt).toBe("A B");
  expect(await web.search("网页", signal)).toEqual([{ ...result, excerpt: "摘要" }]);
});

test("流式更新不会重复把完整旧问答传给窗口", async () => {
  const { model } = fixture();
  const session = createSession(model);
  await session.send("history", 0);
  const scripts: string[] = [];
  const stop = session.observe(renderer((code) => scripts.push(code)));
  await session.send("next", session.snapshot().sequence);
  stop();

  expect(scripts[0]).toContain('"history":');
  expect(scripts[1]).not.toContain('"history":');
  expect(scripts.at(-1)).toContain('"history":');
});
