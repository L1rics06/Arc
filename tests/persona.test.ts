import { expect, test } from "bun:test";
import { defaultPersona, desktopPrompt, readPersona } from "../src/chat/persona";
import { createSession } from "../src/chat/session";
import { requestBody } from "../src/providers/wire";

test("默认简答，允许按需展开，非法或空白人格回退", () => {
  for (const value of ["  ", "长".repeat(241), { traits: "错误类型" }]) {
    expect(readPersona(value)).toBeUndefined();
  }
  expect(desktopPrompt()).toContain(defaultPersona.traits);
  expect(desktopPrompt()).toContain("一到三句");
  expect(desktopPrompt()).toContain("完整内容");
});

test("确认沿用预览人格，下一轮直发读取新偏好，历史只保留问答", async () => {
  let traits = "安静";
  const prompts: (string | undefined)[] = [];
  const session = createSession(
    {
      target: "测试",
      async *generate(_messages, _signal, system) {
        prompts.push(system);
        yield "收到";
      },
    },
    Date.now,
    () => ({ traits }),
  );

  const id = session.submit("早")!;
  const preview = session.snapshot().preview!;
  expect(preview.system).toContain("安静");

  traits = "活泼";
  await session.decide(id, true);
  await session.send("午安", session.snapshot().sequence);

  expect(prompts).toEqual([preview.system, desktopPrompt({ traits })]);
  expect(session.snapshot().history.map((m) => m.text)).toEqual(["早", "收到", "午安", "收到"]);
});

test("OpenAI 聊天只插入一条系统消息，未指定人格的后台请求保持原样", () => {
  const input = [{ role: "user", text: "合成样本" }] as const;
  const system = desktopPrompt({ traits: '温柔"\n换行' });
  const user = { role: "user", content: "合成样本" };
  expect(requestBody("openai", "test", input, system)).toMatchObject({
    messages: [{ role: "system", content: system }, user],
  });

  for (const protocol of ["openai", "messages", "deepseek"] as const) {
    const body = requestBody(protocol, "test", input);
    expect(body).not.toHaveProperty("system");
    expect(body).toMatchObject({ messages: [user] });
  }
});
