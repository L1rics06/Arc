import type { Database } from "bun:sqlite";

/** 只在空库初始化，避免误用其他业务的文件或静默降级较新版本。 */
export function initialize(db: Database) {
  db.run("PRAGMA busy_timeout = 3000");

  db.transaction(() => {
    const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!;
    if (version.user_version === 1) {
      db.query("SELECT operationId, fingerprint FROM arc_events LIMIT 0").all();
      db.query("SELECT revision, delivery, pendingClaim FROM arc_schedules LIMIT 0").all();
      return;
    }

    if (version.user_version !== 0 || db.query("SELECT 1 FROM sqlite_master LIMIT 1").get()) {
      throw Error("unsupported data store");
    }

    // 每个日程只有一个当前修订。提醒时间和投递状态与该修订一起替换。
    db.run(`CREATE TABLE arc_schedules (
      owner TEXT NOT NULL,
      project TEXT NOT NULL,
      id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      title TEXT NOT NULL,
      startsAt INTEGER NOT NULL,
      remindBeforeMinutes INTEGER,
      remindAt INTEGER,
      status TEXT NOT NULL CHECK (status IN ('active', 'cancelled')),
      delivery TEXT NOT NULL CHECK (delivery IN ('none', 'waiting', 'unconfirmed', 'delivered')),
      pendingClaim TEXT,
      CHECK ((delivery = 'unconfirmed') = (pendingClaim IS NOT NULL)),
      PRIMARY KEY (owner, project, id)
    ) STRICT`);

    db.run(`CREATE INDEX arc_due ON arc_schedules (owner, project, delivery, remindAt)`);

    // 使用写入序号还原操作顺序，设备时间回拨也不会颠倒变更历史。
    db.run(`CREATE TABLE arc_events (
      seq INTEGER PRIMARY KEY,
      owner TEXT NOT NULL,
      project TEXT NOT NULL,
      id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      operationId TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      kind TEXT NOT NULL,
      recordedAt INTEGER NOT NULL,
      startsAt INTEGER NOT NULL,
      remindAt INTEGER,
      claimId TEXT,
      outcome TEXT,
      UNIQUE (owner, project, operationId),
      UNIQUE (owner, project, claimId)
    ) STRICT`);

    db.run("CREATE INDEX arc_history ON arc_events (owner, project, id, seq)");
    db.run("PRAGMA user_version = 1");
  }).immediate();
}
