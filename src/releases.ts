export type Release = { version: string; date: string; changes: string[] };

/** 发布号只接受三段十进制整数，禁止把非法版本写入构建目录和 Git 标签。 */
function parts(version: string) {
  const numbers = version.split(".").map(Number);
  if (
    numbers.length !== 3 ||
    numbers.join(".") !== version ||
    numbers.some((n) => !Number.isSafeInteger(n) || n < 0)
  ) {
    throw new Error("无效版本号 " + version);
  }
  return numbers;
}

/** 每个功能和修复只升一次版本，重复编译不会修改版本号。 */
export function nextVersion(version: string, kind: string) {
  const values = parts(version);
  const index = ["major", "minor", "patch"].indexOf(kind);
  if (index < 0) {
    throw new Error("请指定 major、minor 或 patch。");
  }
  return values.map((n, i) => (i < index ? n : i === index ? n + 1 : 0)).join(".");
}

/** 更新记录同时供构建检查和设置窗口读取。只接受按版本倒序的日期标题和纯文本列表。 */
export function readReleases(text: string, current: string): Release[] {
  const history: Release[] = [];
  const sections = text.replaceAll("\r\n", "\n").split(/^## /m).slice(1);
  for (const section of sections) {
    const [header, ...lines] = section.trim().split("\n");
    const match = /^(\S+) · (\d{4}-\d{2}-\d{2})$/.exec(header!);
    const changes = lines.map((line) => line.trim()).filter(Boolean);
    if (!match || !changes.length || changes.some((line) => !line.startsWith("- "))) {
      throw new Error("请检查 CHANGELOG.md 中的版本标题和更新列表。");
    }
    const version = match[1]!;
    const date = match[2]!;
    const numbers = parts(version);
    const newer = history.at(-1);
    if (newer) {
      const previous = parts(newer.version);
      const first = numbers.findIndex((n, i) => n !== previous[i]);
      if (first < 0 || numbers[first]! >= previous[first]!) {
        throw new Error("版本号必须唯一且按从新到旧排列。");
      }
    }
    if (new Date(date).toISOString().slice(0, 10) !== date) {
      throw new Error("无效发布日期 " + date);
    }
    history.push({ version, date, changes: changes.map((line) => line.slice(2)) });
  }
  if (history[0]?.version !== current) {
    throw new Error("package.json 版本与 CHANGELOG.md 首条记录不一致。");
  }
  return history;
}
