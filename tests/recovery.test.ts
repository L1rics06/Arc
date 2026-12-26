import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

function open(path: string) {
  const db = new Database(path);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY, at INTEGER NOT NULL, version INTEGER NOT NULL, cancelled INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS delivered (id TEXT PRIMARY KEY);`);
  return db;
}

// 仅在本地用唯一行代替通知，无法证明外部服务恰好投递一次。
function resume(db: Database, now: number, id: string, version: number) {
  return db.run(`INSERT OR IGNORE INTO delivered(id)
    SELECT id FROM plans WHERE id=? AND version=? AND cancelled=0 AND at<=?`,
    [id, version, now]).changes;
}

test("P12 模拟休眠跨越到期时间，拒绝取消与旧版本，重放不重复", () => {
  const db = open(":memory:");
  try {
    const due = Date.parse("2026-12-27T15:30:00+08:00");
    db.run("INSERT INTO plans VALUES('a',?,1,0),('b',?,1,0)", [due, due]);
    expect(resume(db, due - 60_000, "a", 1)).toBe(0);
    db.run("UPDATE plans SET cancelled=1 WHERE id='b'");
    db.run("UPDATE plans SET version=2 WHERE id='a'");
    const wake = Date.parse("2026-12-27T09:00:00+01:00");
    expect(resume(db, wake, "b", 1)).toBe(0);
    expect(resume(db, wake, "a", 1)).toBe(0);
    expect(resume(db, wake, "a", 2)).toBe(1);
    expect(resume(db, wake, "a", 2)).toBe(0);
  } finally { db.close(); }
});

test("P12 子进程在提交前后被终止，重启后先查结果", async () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-crash-"));
  const path = join(dir, "test.sqlite");
  try {
    for (const id of ["pending", "committed"]) {
      let db = open(path);
      db.run("INSERT INTO plans VALUES(?,1,1,0)", [id]);
      db.close();
      const child = Bun.spawn([process.execPath, "-e", `
        import { Database } from "bun:sqlite";
        const db = new Database(process.env.TEST_DB);
        db.exec("BEGIN IMMEDIATE");
        db.run("INSERT INTO delivered VALUES(?)", [process.env.TEST_ID]);
        if (process.env.TEST_ID === "committed") db.exec("COMMIT");
        console.log("ready");
        await Bun.sleep(10000);
      `], { env: { ...process.env, TEST_DB: path, TEST_ID: id }, stdout: "pipe" });
      try {
        const message = await child.stdout.getReader().read();
        expect(new TextDecoder().decode(message.value).trim()).toBe("ready");
      } finally { child.kill(); await child.exited; }
      db = open(path);
      try {
        expect(resume(db, 2, id, 1)).toBe(id === "pending" ? 1 : 0);
        expect(resume(db, 3, id, 1)).toBe(0);
      } finally { db.close(); }
    }
  } finally { rmSync(dir, { recursive: true }); }
});
