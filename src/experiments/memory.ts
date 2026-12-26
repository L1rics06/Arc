import { Database } from "bun:sqlite";

interface Snapshot { version: number; value: string | null }
interface Receipt extends Snapshot { expected: number }

// 仅供合成样本。每个项目一条规则，撤销也推进版本。
export class Preferences {
  offline = false;
  private db: Database;
  private closed = false;

  constructor(path: string) {
    this.db = new Database(path);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS prefs(project TEXT PRIMARY KEY, version INTEGER NOT NULL, value TEXT);
      CREATE TABLE IF NOT EXISTS ops(project TEXT, op TEXT, expected INTEGER NOT NULL,
        value TEXT, version INTEGER NOT NULL, PRIMARY KEY(project,op));
    `);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  grant(project: string, allowed: boolean, signal: AbortSignal) {
    const db = this.db;
    const guard = () => {
      if (signal.aborted || !allowed || this.closed) throw new Error("denied");
      if (this.offline) throw new Error("offline");
    };
    const read = (): Snapshot => {
      guard();
      return db.query<Snapshot, [string]>("SELECT version,value FROM prefs WHERE project=?")
        .get(project) ?? { version: 0, value: null };
    };
    // 受信确认入口持有写权限。插件只接收 read。
    const confirm = (op: string, expected: number, value: string | null) => {
      guard();
      return db.transaction(() => {
        guard();
        const prev = db.query<Receipt, [string, string]>(
          "SELECT expected,value,version FROM ops WHERE project=? AND op=?",
        ).get(project, op);
        if (prev) {
          if (prev.expected !== expected || prev.value !== value) throw new Error("replay mismatch");
          return prev.version;
        }
        if (read().version !== expected) throw new Error("conflict");
        const next = expected + 1;
        db.run("INSERT OR REPLACE INTO prefs VALUES(?,?,?)", [project, next, value]);
        db.run("INSERT INTO ops VALUES(?,?,?,?,?)", [project, op, expected, value, next]);
        return next;
      }).immediate();
    };
    return { read, confirm };
  }
}
