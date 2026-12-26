import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discover, startRuntime } from "../src/experiments/phase0";
import { Preferences } from "../src/experiments/memory";

test("清单拒绝重复和未知入口", () => {
  const item = { id: "sample-1", version: 1, entry: "probe" };
  expect(() => discover(JSON.stringify([item, item]))).toThrow();
  expect(() => discover(JSON.stringify([{ ...item, entry: "external" }]))).toThrow();
});

test("100 个清单，100 轮装卸与半初始化失败", async () => {
  const lab = startRuntime(":memory:");
  const rows = Array.from({length: 100}, (_, i) => ({id: "sample-" + i, entry: "probe", version: 1}));
  try { await lab.exercise(JSON.stringify(rows), () => {}); }
  finally { await lab.stop(); }
});

test("关闭再开库，恢复与撤销、并发冲突、离线", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-test-"));
  try {
    for (const step of ["save", "restore"] as const) {
      const lab = startRuntime(join(dir, "prefs.sqlite"));
      try { await lab.verify(step); } finally { await lab.stop(); }
    }
  } finally { rmSync(dir, { recursive: true }); }
});

test("回执绑定参数，撤权拒绝迟到写入，项目隔离", async () => {
  const store = new Preferences(":memory:");
  try {
    const controller = new AbortController();
    const a = store.grant("a", true, controller.signal);
    const b = store.grant("b", true, controller.signal);
    a.confirm("1", 0, "ok");
    expect(() => a.confirm("1", 0, null)).toThrow("replay mismatch");
    expect(b.read().version).toEqual(0);
    const pending = Promise.resolve().then(() => a.confirm("2", 1, "late"));
    controller.abort();
    await expect(pending).rejects.toThrow("denied");
    expect(store.grant("a", true, new AbortController().signal).read().value).toBe("ok");
  } finally { store.close(); }
});
