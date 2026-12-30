import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage, Model } from "../src/chat/contracts";
import { createSession } from "../src/chat/session";
import { openConversations } from "../src/data/conversations";
import { connect } from "../src/providers/model";

/** 每个用例独占数据库，只存合成内容。 */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "arc-conversations-"));
  const path = join(dir, "chat.sqlite");
  const requests: (readonly ChatMessage[])[] = [];
  const model: Model = {
    target: "合成服务",
    binding: "a",
    async *generate(messages) {
      requests.push(messages);
      yield "**答复** $x$";
    },
  };
  const sessions: ReturnType<typeof createSession>[] = [];
  function start(provider = model) {
    const session = createSession(
      provider,
      Date.now,
      () => ({ traits: "测试语气" }),
      {},
      {
        name: "搜索",
        async search() {
          return [{ title: "资料", url: "https://example.org/1", excerpt: "临时摘要" }];
        },
      },
      () => openConversations(path),
    );
    sessions.push(session);
    return session;
  }
  return {
    path,
    start,
    requests,
    model,
    [Symbol.dispose]() {
      for (const session of sessions) {
        session.close();
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("恢复上次选中的完整问答和来源，其他话题、原图、草稿和临时字段不会进入续聊", async () => {
  using f = fixture();
  const a = f.start();
  const first = a.snapshot().conversation!;
  a.attach("data:image/png;base64,synthetic");
  await a.send("看图", a.snapshot().sequence);
  await a.send("查资料：主题", a.snapshot().sequence);
  await a.decideSearch(a.snapshot().searchRequest!.id, "临时搜索词");

  a.switchConversation();
  await a.send("另一个话题", a.snapshot().sequence);
  a.switchConversation(first);
  a.edit("未发送草稿");
  a.close();

  const b = f.start();
  const restored = b.snapshot();
  expect(restored.conversation).toBe(first);
  expect(restored.history).toHaveLength(4);
  expect(restored.history.at(-1)?.sources?.[0]?.title).toBe("资料");
  expect(restored.conversations?.[0]?.title).toBe("另一个话题");
  expect(restored.draft).toBe("");
  expect(restored.image).toBeUndefined();
  expect(restored.storageIssue).toBeUndefined();
  expect(readFileSync(f.path).toString()).not.toMatch(
    /synthetic|测试语气|临时摘要|临时搜索词|未发送草稿/,
  );

  await b.send("继续", restored.sequence);
  expect(f.requests.at(-1)?.map((m) => m.text)).toEqual([
    "看图",
    "**答复** $x$",
    "查资料：主题",
    "**答复** $x$",
    "继续",
  ]);
});

test("新建空白对话也能保持边界，已删除记录重开不会复活", async () => {
  using f = fixture();
  const first = f.start();
  await first.send("甲", 0);
  first.switchConversation();
  first.close();

  const second = f.start();
  expect(second.snapshot().history).toBeEmpty();
  second.removeConversation(second.snapshot().conversations![0]!.id);
  second.close();

  const third = f.start();
  expect(third.snapshot().conversations).toBeEmpty();
  expect(third.snapshot().history).toBeEmpty();
  expect(readFileSync(f.path).toString()).not.toContain("甲");
});

test("关停后迟到的输出、未确认的请求和半截回答都不恢复", async () => {
  using f = fixture();
  const gate = Promise.withResolvers<void>();
  const session = f.start({
    ...f.model,
    async *generate() {
      yield "半截";
      await gate.promise;
      yield "结束";
    },
  });
  const running = session.send("不可提交", 0);
  await Bun.sleep(0);
  session.close();
  gate.resolve();
  await running;

  const second = f.start();
  await second.send("查论文：待确认", 0);
  expect(second.snapshot().searchRequest).toBeDefined();
  second.close();
  const next = f.start().snapshot();
  expect(next.history).toBeEmpty();
  expect(next.conversations).toBeEmpty();
  expect(next.searchRequest).toBeUndefined();
});

test("同域名同名模型换路径不复用记录，凭据不参与连接标识", async () => {
  using f = fixture();
  const model = (path: string, token: string) =>
    connect({
      model: "m",
      protocol: "openai",
      endpoint: "https://example.org/" + path,
      token,
    });
  const old = model("one", "first");
  expect(old.binding).toBe(model("one", "second").binding);
  expect(old.binding).not.toBe(model("two", "first").binding);
  const session = f.start({ ...old, generate: f.model.generate });
  await session.send("甲", 0);
  session.close();

  const next = f.start(model("two", "first"));
  const item = next.snapshot().conversations![0]!;
  expect(item.unavailable).toBe(true);
  next.switchConversation(item.id);
  expect(next.snapshot().history).toBeEmpty();
  next.useModel(old);
  next.switchConversation(item.id);
  expect(next.snapshot().history[0]?.text).toBe("甲");
});

test("多实例旧修订写入失败会提示，不能覆盖先完成的对话", async () => {
  using f = fixture();
  const first = f.start();
  const second = f.start();
  await first.send("先写", 0);
  await second.send("过期", 0);

  expect(second.snapshot().storageIssue).toContain("未能保存");
  expect(second.snapshot().history[0]?.text).toBe("过期");
  first.close();
  second.close();
  expect(f.start().snapshot().history[0]?.text).toBe("先写");
});

test("未知数据库版本保留原文件，本轮仍可在内存中问答", async () => {
  using f = fixture();
  const db = new Database(f.path);
  db.exec("PRAGMA user_version=99;");
  db.close();
  const before = readFileSync(f.path);

  const session = f.start();
  await session.send("合成", 0);
  expect(session.snapshot().storageIssue).toContain("无法读取");
  expect(session.snapshot().history).toHaveLength(2);
  expect(readFileSync(f.path).equals(before)).toBe(true);
});

test("写入失败原子回滚，来源只接纳可展示字段", () => {
  const store = openConversations(":memory:");
  try {
    store.load();
    const event = {
      kind: "append",
      id: 1,
      question: "问题",
      answer: "答案",
      target: "测试",
      binding: "test",
    } as const;
    expect(() =>
      store.commit({ ...event, sources: [{ title: "非法", url: "file:///fake" }] }),
    ).toThrow();
    store.commit(event);
    expect(store.load().conversations[0]?.history).toHaveLength(2);
  } finally {
    store.close();
  }
});
