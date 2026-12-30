import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Model } from "../src/chat/contracts";
import { createSession } from "../src/chat/session";
import { panelActions } from "../src/desktop/panel";
import {
  modelCatalog,
  modelOptions,
  preferenceStore,
  type Setting,
  switches,
} from "../src/desktop/settings";
import { createTools } from "../src/desktop/tools";
import { screenshot } from "../src/plugins/screenshot";

const fixture: Model = {
  target: "glm-5.3-flash · https://fixture.invalid",
  async *generate() {
    yield "合成回答";
  },
};

test("型号和来源按配置列出，显式选择优先，页面拿不到服务地址或凭据", () => {
  const env = {
    ARC_MODEL: "test-custom",
    ARC_API_KEY: "private-test-key",
    ARC_ENDPOINT: "https://a.invalid/test",
  };
  const catalog = modelCatalog(env, "test-deepseek", "glm", fixture);
  expect(catalog.initial).toBe("custom");
  const rows = modelOptions(catalog.models, catalog.initial);
  expect(rows.map((x) => x.id)).toEqual(["deepseek-flash", "deepseek-v4-pro", "glm", "custom"]);
  expect(rows.filter((row) => row.selected)).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toMatch(/private-test-key|test-deepseek|invalid|https:/);
});

test("恢复用户选择，模型缺失和显式配置不完整时都不借用其他提供方", () => {
  expect(modelCatalog({}, "secret", "glm", fixture).initial).toBe("glm");
  expect(modelCatalog({}, "secret", "deepseek-v4-pro", fixture).initial).toBe("deepseek-v4-pro");
  expect(modelCatalog({}, undefined, "deepseek-flash", fixture).initial).toBeUndefined();
  expect(modelCatalog({ ARC_MODEL: "invalid" }, "secret", "glm", fixture).initial).toBeUndefined();
  expect(
    modelCatalog(
      { ARC_PROVIDER: "deepseek", ARC_MODEL: "deepseek-flash" },
      "secret",
      "glm",
      fixture,
    ).initial,
  ).toBe("deepseek-flash");
});

test("切换前需要显式同意清空前文，保留未发送草稿且后续请求不泄漏旧内容", async () => {
  const session = createSession(fixture);
  await session.send("旧问题", 0);
  session.edit("新草稿");
  const calls: string[] = [];
  const next: Model = {
    target: "other",
    async *generate(messages) {
      calls.push(...messages.map((m) => m.text));
      yield "新回答";
    },
  };
  expect(session.useModel(next)).toBe(false);
  expect(session.snapshot().history).toHaveLength(2);
  expect(session.useModel(next, true)).toBe(true);
  expect(session.snapshot().draft).toBe("新草稿");
  expect(session.snapshot().history).toHaveLength(0);
  const work = session.send("新草稿", session.snapshot().sequence);
  expect(session.useModel(fixture, true)).toBe(false);
  await work;
  expect(calls).toEqual(["新草稿"]);
});

test("新增能力沿用同一组开关，拒绝重复标识、未知选项和非布尔值", async () => {
  let enabled = false;
  const item: Setting = {
    id: "fixture",
    label: "合成工具",
    hint: "仅用于测试",
    icon: "crop",
    group: "plugins",
    read: () => enabled,
    apply(value) {
      enabled = value;
    },
  };
  expect(() => switches([item, item])).toThrow();
  const registry = switches([item]);
  expect(await registry.change("other", true)).toBe(false);
  expect(await registry.change(item.id, "false")).toBe(false);
  expect(await registry.change(item.id, true)).toBe(true);
  expect(registry.list()[0]?.enabled).toBe(true);
  expect(registry.list()[0]).not.toHaveProperty("apply");
});

test("未定制人格时偏好仅保存版本、型号标识和开关，兼容损坏的文件", () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-test-"));
  const path = join(dir, "settings.json");
  try {
    const store = preferenceStore(path);
    expect(store.read().switches).toEqual({});
    expect(
      store.save("glm", [
        { id: "dock", label: "临时", hint: "其他", icon: "dock", enabled: false, group: "general" },
      ]),
    ).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      version: 1,
      model: "glm",
      switches: { dock: false },
    });
    expect(preferenceStore(path).read()).toEqual({ model: "glm", switches: { dock: false } });
    writeFileSync(path, '{"version":1,"model":"untrusted","switches":{"dock":"false"}}');
    expect(store.read()).toEqual({ switches: {} });
    expect(store.save("glm", [], { traits: "  干脆利落  " })).toBe(true);
    expect(preferenceStore(path).read().persona).toEqual({ traits: "干脆利落" });

    expect(store.save("glm", [])).toBe(true);
    expect(store.read().persona).toBeUndefined();
    writeFileSync(path, "not json");
    expect(store.read()).toEqual({ switches: {} });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("重新启用截图后立即保存开关，无需等待 Cordis 完成挂载", async () => {
  const tools = createTools(() => {});
  const tool = screenshot(async () => undefined);
  try {
    tools.enable(tool);
    expect(tools.enabled(tool.id)).toBe(true);
    await Bun.sleep(0);
    await tools.disable(tool.id);
    expect(tools.enabled(tool.id)).toBe(false);
    tools.enable(tool);
    expect(tools.enabled(tool.id)).toBe(true);
    await Bun.sleep(0);
    expect(tools.list()).toHaveLength(1);
  } finally {
    await tools.close();
  }
  expect(tools.enabled(tool.id)).toBe(false);
});

test("旧窗口不能通过设置通道发起模型切换", () => {
  const session = createSession(fixture);
  const calls: unknown[] = [];
  const receive = panelActions(
    session,
    "current",
    () => {},
    undefined,
    undefined,
    (command) => calls.push(command),
  );
  const command = { action: "settings", value: { kind: "model", id: "glm" } };
  receive({ ...command, token: "old" });
  expect(calls).toBeEmpty();
  receive({ ...command, token: "current" });
  expect(calls).toEqual([command.value]);
});

test("自定义快捷键按规范形式保存并恢复，默认值不写入，无效值回到默认", () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-test-"));
  const path = join(dir, "settings.json");
  try {
    const store = preferenceStore(path);

    // 操作：先存默认组合键，再存带大小写与别名的自定义组合键。
    expect(store.save("glm", [], undefined, "Control+Alt+F9")).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).not.toHaveProperty("shortcut");
    expect(store.save("glm", [], undefined, "alt+ctrl+k")).toBe(true);

    // 断言：文件原样记录宿主给的值，读取时收敛为规范形式。
    expect(JSON.parse(readFileSync(path, "utf8")).shortcut).toBe("alt+ctrl+k");
    expect(preferenceStore(path).read().shortcut).toBe("Control+Alt+K");

    // 无法规范化或会被宿主误解析的组合不能恢复成快捷键。
    for (const bad of ["F9", "Shift+A", "Foo+F9", 42, ""]) {
      writeFileSync(path, JSON.stringify({ version: 1, shortcut: bad }));
      expect(preferenceStore(path).read().shortcut).toBeUndefined();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
