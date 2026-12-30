import { expect, test } from "bun:test";
import changelog from "../CHANGELOG.md" with { type: "text" };
import config from "../electrobun.config";
import { version } from "../package.json";
import { nextVersion, readReleases } from "../src/releases";

test("发布号、打包配置和关于页的最新记录一致", () => {
  const releases = readReleases(changelog, version);
  expect(config.app.version).toBe(version);
  expect(releases[0]?.version).toBe(version);
  expect(releases[0]?.changes.length).toBeGreaterThan(0);
});

test("功能升级清零修订号，修复和主版本升级分别计数", () => {
  expect(nextVersion("0.9.8", "minor")).toBe("0.10.0");
  expect(nextVersion("0.9.8", "patch")).toBe("0.9.9");
  expect(nextVersion("0.9.8", "major")).toBe("1.0.0");
  expect(() => nextVersion("0.9.8", "other")).toThrow();
  expect(() => nextVersion("0.09.8", "minor")).toThrow();
});

test("更新记录拒绝版本错位、重复、倒序错误和空记录", () => {
  const entry = "## 0.10.0 · 2026-12-30\r\n\r\n- 测试\r\n";
  expect(readReleases(entry, "0.10.0")[0]?.changes).toEqual(["测试"]);
  expect(() => readReleases(entry, "0.9.0")).toThrow();
  expect(() => readReleases(entry + entry, "0.10.0")).toThrow();
  expect(() => readReleases(entry + entry.replace("0.10.0", "1.0.0"), "0.10.0")).toThrow();
  expect(() => readReleases(entry.replace("- 测试", ""), "0.10.0")).toThrow();
});
