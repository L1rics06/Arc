import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modelCatalog, preferenceStore } from "../src/desktop/settings";
import { readApi, sameApiService } from "../src/providers/api";
import { connect } from "../src/providers/model";

const profile = {
  protocol: "openai",
  endpoint: "https://fixture.invalid/v1/",
  auth: "bearer",
  textOnly: false,
  model: "fixture",
} as const;

test("统一地址并隔离 API 凭据，拒绝歧义路径、远程免密和额外字段", () => {
  const api = readApi(profile)!;
  expect(api.endpoint).toBe("https://fixture.invalid/v1/chat/completions");
  expect(readApi({ ...api, token: "synthetic", screen: true })).toEqual(api);
  expect(readApi({ ...profile, protocol: "messages" })?.endpoint).toBe(
    "https://fixture.invalid/v1/messages",
  );
  expect(readApi({ ...profile, endpoint: "http://localhost:8080", auth: "none" })?.endpoint).toBe(
    "http://localhost:8080/v1/chat/completions",
  );
  expect(sameApiService(api, { ...api, model: "other" })).toBe(true);
  expect(sameApiService(api, { ...api, endpoint: api.endpoint + "/other" })).toBe(false);

  for (const change of [
    { endpoint: "https://fixture.invalid/?key=synthetic" },
    { endpoint: "https://user:pass@fixture.invalid" },
    { endpoint: "https://fixture.invalid/v1/messages" },
    { endpoint: "http://fixture.invalid" },
    { endpoint: "https://fixture.invalid/#secret" },
    { model: "two words" },
    { auth: "x-api-key" },
    { auth: "none" },
    { protocol: "deepseek" },
  ]) {
    expect(readApi({ ...profile, ...change })).toBeUndefined();
  }
});

test("重启恢复截图键和 API，缺失凭据不借用预设，环境变量保持优先", () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-api-"));
  const file = join(dir, "settings.json");
  try {
    const store = preferenceStore(file);
    const dirty = { ...profile, token: "synthetic" };
    expect(store.save("api", [], undefined, undefined, undefined, undefined, "Alt+S", dirty)).toBe(
      true,
    );
    expect(readFileSync(file, "utf8")).not.toContain("synthetic");
    const saved = store.read();
    expect(saved.captureShortcut).toBe("Alt+S");
    expect(saved.api).toEqual(readApi(profile));
    const glm = connect({ ...profile, token: "synthetic" });
    expect(modelCatalog({}, "preset", saved.model, glm, saved.api).initial).toBeUndefined();
    expect(modelCatalog({}, "preset", saved.model, glm, saved.api, "synthetic").initial).toBe(
      "api",
    );
    const env = { ARC_ENDPOINT: "http://localhost:8000", ARC_MODEL: "override" };
    const entries = modelCatalog(env, undefined, saved.model, glm, saved.api, "synthetic");
    expect(entries.initial).toBe("custom");
    expect(entries.models.get("api")?.respond).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Messages 可独立使用 x-api-key，文字连接在发请求前拒绝图片", async () => {
  const api = readApi({ ...profile, protocol: "messages", auth: "x-api-key", textOnly: true })!;
  const calls: Headers[] = [];
  const model = connect({ ...api, token: "synthetic" }, async (_url, init) => {
    calls.push(new Headers(init.headers));
    return new Response('data: {"type":"message_stop"}\n\n');
  });

  const signal = new AbortController().signal;
  await expect(
    Array.fromAsync(model.generate([{ role: "user", text: "", image: "png" }], signal)),
  ).rejects.toThrow();
  expect(calls).toBeEmpty();
  await Array.fromAsync(model.generate([{ role: "user", text: "test" }], signal));
  expect(calls[0]?.get("x-api-key")).toBe("synthetic");
  expect(calls[0]?.has("authorization")).toBe(false);
});
