import { readFileSync, writeFileSync } from "node:fs";
import { nextVersion, readReleases } from "../src/releases";

/** 只标记已提交且验证过的当前版本。已有同名标签时 Git 会拒绝覆盖。 */
function tag(version: string) {
  const status = Bun.spawnSync(["git", "status", "--porcelain"], { windowsHide: true });
  if (!status.success || status.stdout.length) {
    throw new Error("请检查工作区并先提交本次版本的文件。");
  }
  const build = JSON.parse(readFileSync(".lab/release/Arc/Resources/version.json", "utf8"));
  if (build.identifier !== "local.arc.desktop" || build.version !== version) {
    throw new Error("请先构建当前版本。");
  }
  const result = Bun.spawnSync(["git", "tag", "-a", "v" + version, "-m", "Arc v" + version], {
    windowsHide: true,
    stderr: "inherit",
  });
  if (!result.success) {
    throw new Error("没有创建标签，请检查 Git 状态和现有标签。");
  }
  console.log("已创建本地标签 v" + version);
}

/** 同步写入版本和更新记录，验证失败不写入，第二个文件写入失败时恢复第一个。 */
function bump(kind: string, summary: string) {
  const manifest = readFileSync("package.json", "utf8");
  const current = JSON.parse(manifest).version as string;
  const log = readFileSync("CHANGELOG.md", "utf8");
  readReleases(log, current);
  if (kind === "check") {
    console.log("Arc v" + current);
    return;
  }
  if (kind === "tag") {
    tag(current);
    return;
  }
  if (!summary || /[\r\n]/.test(summary)) {
    throw new Error('用法 bun run bump minor "功能说明" 或 bun run bump patch "修复说明"');
  }

  const version = nextVersion(current, kind);
  const date = new Date().toLocaleDateString("sv-SE");
  const entry = "## " + version + " · " + date + "\n\n- " + summary + "\n\n";
  const updated = log.replace(/^## /m, () => entry + "## ");
  readReleases(updated, version);
  const next = manifest.replace(/("version"\s*:\s*")[^"]+"/, (_, prefix) => prefix + version + '"');
  if (JSON.parse(next).version !== version) {
    throw new Error("无法更新 package.json。");
  }
  writeFileSync("CHANGELOG.md", updated);
  try {
    writeFileSync("package.json", next);
  } catch (error) {
    writeFileSync("CHANGELOG.md", log);
    throw error;
  }
  console.log("Arc v" + current + " → v" + version + "，请核对更新记录并完成验证后打标签。");
}

bump(Bun.argv[2] ?? "", Bun.argv.slice(3).join(" ").trim());
