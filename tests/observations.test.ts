import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Finding, openExistingObservations, openObservations } from "../src/data/observations";

/** 一天的毫秒数，测试按相对偏移构造时间戳。 */
const DAY = 24 * 60 * 60 * 1000;

/** 独立连接只数行，不调用会顺手清理过期记录的 list。 */
function storedRows(file: string) {
  const db = new Database(file, { readonly: true });
  const query = db.prepare("SELECT COUNT(*) AS count FROM observations");
  try {
    return (query.get() as { count: number }).count;
  } finally {
    query.finalize();
    db.close();
  }
}

/** 构造一条合法的发现内容，各参数用于生成互不相同的记录。 */
function finding(index: number): Finding {
  return { category: `类别${index % 10}`, topic: `主题-${index}`, summary: `摘要内容-${index}` };
}

/** 以给定基准生成互不相同的毫秒时间戳，1 秒间隔，避免同刻排序歧义。 */
function atOf(index: number, base: number): number {
  return base - index * 1000;
}

describe("observations 存储内存库", () => {
  it("增删查与清空按时间倒序", () => {
    const store = openObservations(":memory:");
    const now = Date.now();

    store.add("app-a", finding(1), now - 2000);
    store.add("app-b", finding(2), now - 1000);

    const list = store.list();
    expect(list.length).toBe(2);
    expect(list[0]!.app).toBe("app-b");
    expect(list[0]!.at).toBe(now - 1000);
    expect(list[1]!.app).toBe("app-a");

    store.remove(list[1]!.id);
    expect(store.list().length).toBe(1);

    store.clear();
    expect(store.list().length).toBe(0);

    store.close();
  });

  it("连续相同内容去重，换应用或内容变化则保留", () => {
    const store = openObservations(":memory:");
    const now = Date.now();

    store.add("app-a", finding(1), now - 3000);
    // 相同应用与相同内容仅 at 不同，视为连续重复，跳过写入。
    store.add("app-a", finding(1), now - 2000);
    expect(store.list().length).toBe(1);

    store.add("app-b", finding(1), now - 1000);
    store.add("app-a", finding(2), now);
    expect(store.list().length).toBe(3);
    expect(store.list()[0]!.summary).toBe("摘要内容-2");

    store.close();
  });

  it("非法输入抛错且不产生写入", () => {
    const store = openObservations(":memory:");
    const base = { category: "类别", topic: "主题", summary: "摘要" };

    expect(() => store.add("x".repeat(64), base, Date.now())).toThrow();
    expect(() => store.add("", base, Date.now())).toThrow();
    expect(() => store.add("   ", base, Date.now())).toThrow();
    expect(() => store.add("app", { ...base, category: "c".repeat(17) }, Date.now())).toThrow();
    expect(() => store.add("app", { ...base, topic: "t".repeat(41) }, Date.now())).toThrow();
    expect(() => store.add("app", { ...base, summary: "s".repeat(121) }, Date.now())).toThrow();
    expect(() => store.add("app", { ...base, summary: "  " }, Date.now())).toThrow();
    expect(() => store.add("app", { ...base, summary: "a\nb" }, Date.now())).toThrow();
    expect(() => store.add("app", { ...base, summary: "a\u0001b" }, Date.now())).toThrow();
    expect(() => store.add("app", base, Number.NaN)).toThrow();
    expect(() => store.add("app", base, 0)).toThrow();
    expect(() => store.add("app", base, 1.5)).toThrow();
    // 时间戳超出安全整数范围同样拒绝。
    expect(() => store.add("app", base, Number.MAX_SAFE_INTEGER + 1)).toThrow();
    expect(() => store.add("app", null as unknown as Finding, Date.now())).toThrow();

    expect(store.list().length).toBe(0);

    store.close();
  });

  it("非法 id 静默忽略，有效 id 正常删除", () => {
    const store = openObservations(":memory:");
    const now = Date.now();

    store.add("app", finding(1), now);
    const id = store.list()[0]!.id;

    expect(() => store.remove(0)).not.toThrow();
    expect(() => store.remove(-1)).not.toThrow();
    expect(() => store.remove(Number.NaN)).not.toThrow();
    expect(() => store.remove(Number.MAX_SAFE_INTEGER + 1)).not.toThrow();
    expect(() => store.remove(999999)).not.toThrow();
    expect(store.list().length).toBe(1);

    store.remove(id);
    expect(store.list().length).toBe(0);

    store.close();
  });
});

describe("observations 保留策略", () => {
  // 以“现在”为基准构造时间戳；写死的小数值落在 1970 年，写入即被 30 天裁剪清掉。
  const base = Date.now();

  it("启动不创建缺失的库，重开已有库立即移除离线期间到期的记录", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-retention-"));
    const file = join(dir, "nested", "obs.sqlite");
    try {
      expect(openExistingObservations(file)).toBeUndefined();
      expect(existsSync(join(dir, "nested"))).toBe(false);

      const store = openObservations(file, { now: () => base });
      store.add("demo", finding(1), base - 29 * DAY);
      store.add("demo", finding(2), base);
      store.close();
      expect(storedRows(file)).toBe(2);

      const reopened = openExistingObservations(file, { now: () => base + DAY });
      reopened?.close();
      expect(storedRows(file)).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it("不打开记忆页也按到期顺序清理，空库和关闭时撤销定时器", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-expire-"));
    const file = join(dir, "obs.sqlite");
    let time = base;
    let changes = 0;
    const timers = new Map<() => void, number>();
    const store = openObservations(file, {
      now: () => time,
      after(callback, delay) {
        timers.set(callback, delay);
        return () => timers.delete(callback);
      },
      expired() {
        changes++;
      },
    });
    try {
      store.add("demo", finding(1), base - 30 * DAY);
      expect(storedRows(file)).toBe(0);
      expect(timers.size).toBe(0);

      store.add("demo", finding(2), base);
      expect([...timers.values()][0]!).toBeLessThan(2 ** 31);
      store.add("demo", finding(3), base - 30 * DAY + 800);
      expect([...timers.values()]).toEqual([800]);

      const wake = [...timers.keys()][0]!;
      timers.delete(wake);
      time += 800;
      wake();
      expect(storedRows(file)).toBe(1);
      expect(changes).toBe(1);
      expect(timers.size).toBe(1);

      store.clear();
      expect(timers.size).toBe(0);
      store.add("demo", finding(4), time);
      const late = [...timers.keys()][0]!;
      store.close();
      late();
      expect(timers.size).toBe(0);
      expect(changes).toBe(1);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it("仅保留最近 100 条且最新在前", () => {
    const store = openObservations(":memory:");

    for (let i = 0; i < 120; i++) {
      store.add(`app-${i}`, finding(i), atOf(119 - i, base));
    }

    const list = store.list();
    expect(list.length).toBe(100);
    expect(list[0]!.summary).toBe("摘要内容-119");
    expect(list[99]!.summary).toBe("摘要内容-20");

    store.close();
  });

  it("清理 30 天前的旧记录", () => {
    const store = openObservations(":memory:");

    store.add("app-old", finding(1), base - 31 * DAY);
    store.add("app-new", finding(2), base);

    const list = store.list();
    expect(list.length).toBe(1);
    expect(list[0]!.app).toBe("app-new");

    store.close();
  });

  it("同内容的新记录不会被刚过期的旧记录吞掉", () => {
    const store = openObservations(":memory:");
    const now = Date.now();

    // 先写入一条已过期记录，再写入同应用同内容的当前记录；
    // 裁剪必须先于去重，否则后者会被当作连续重复跳过。
    store.add("app-a", finding(1), now - 31 * DAY);
    store.add("app-a", finding(1), now);

    const list = store.list();
    expect(list.length).toBe(1);
    expect(list[0]!.at).toBe(now);

    store.close();
  });
});

describe("observations 初始化与持久化", () => {
  it("合成临时路径下重开可读回记录，close 后操作抛错", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-observations-"));
    const file = join(dir, "obs.sqlite");
    const store = openObservations(file);
    const at = Date.now();

    store.add("app-persist", finding(7), at);
    store.close();
    // 重复 close 安全，再次写入抛错。
    expect(() => store.close()).not.toThrow();
    expect(() => store.list()).toThrow();
    expect(() => store.add("app", finding(1), Date.now())).toThrow();

    const reopened = openObservations(file);
    const list = reopened.list();
    expect(list.length).toBe(1);
    expect(list[0]!.app).toBe("app-persist");
    expect(list[0]!.topic).toBe("主题-7");
    reopened.close();

    // 刚写入的库文件可能被杀毒软件等瞬时锁定，重试几次再删，避免 Windows 偶发 EBUSY。
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("打开非数据库文件立即抛错，不留半初始化句柄", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-observations-bad-"));
    const file = join(dir, "bad.sqlite");
    writeFileSync(file, "definitely not a sqlite database");

    expect(() => openObservations(file)).toThrow();

    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
});
