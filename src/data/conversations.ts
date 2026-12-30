import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ChatMessage, Source } from "../chat/contracts";
import type { ConversationJournal, JournalEvent } from "../chat/journal";

const schema = `
  CREATE TABLE journal (revision INTEGER NOT NULL, active INTEGER);
  INSERT INTO journal VALUES (0, NULL);
  CREATE TABLE conversations (
    id INTEGER PRIMARY KEY,
    target TEXT NOT NULL,
    binding TEXT NOT NULL,
    touched INTEGER NOT NULL
  );
  CREATE TABLE turns (
    seq INTEGER PRIMARY KEY,
    conversation INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    sources TEXT NOT NULL
  );
  CREATE INDEX turn_order ON turns(conversation, seq);
  PRAGMA user_version = 1;
`;

function check(valid: unknown): asserts valid {
  if (!valid) {
    throw new Error("对话记录无效或已被其他实例修改");
  }
}

/** 只保留标题和可打开的 HTTPS 来源。即便本地文件被改动也不能恢复其他协议。 */
function references(value: unknown): readonly Source[] {
  check(Array.isArray(value) && value.length <= 5);
  return Object.freeze(
    value.map((item) => {
      check(typeof item?.title === "string" && item.title.length <= 512);
      check(typeof item.url === "string" && item.url.length <= 8192);
      const url = URL.parse(item.url);
      check(url?.protocol === "https:" && !url.username && !url.password);
      return Object.freeze({ title: item.title, url: url.href });
    }),
  );
}

function text(value: unknown, max: number): string {
  check(typeof value === "string" && value.trim() && value.length <= max);
  return value;
}

/** 独立的本机 SQLite 文件。未知版本、损坏和写入竞争均停止写入，保留原文件。 */
export function openConversations(
  path = join(
    process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
    "Arc",
    "conversations.sqlite",
  ),
): ConversationJournal {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new Database(path, { create: true, strict: true });
  let revision: number | undefined;
  let closed = false;
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA busy_timeout=500;");
    db.transaction(() => {
      const version = db
        .query<{ user_version: number }, []>("PRAGMA user_version")
        .get()?.user_version;
      if (version === 0) {
        check(!db.query("SELECT 1 FROM sqlite_master LIMIT 1").get());
        db.exec(schema);
      } else {
        check(version === 1);
      }
    }).immediate();
  } catch (error) {
    db.close();
    throw error;
  }

  /** 元数据和问答读取使用同一快照，避免从两个不同版本拼接输入。 */
  const load = db.transaction(() => {
    check(!closed);
    const meta = db
      .query<{ revision: number; active: number | null }, []>(
        "SELECT revision, active FROM journal",
      )
      .get();
    check(meta && Number.isSafeInteger(meta.revision) && meta.revision >= 0);
    const rows = db
      .query<{ id: number; target: string; binding: string }, []>(
        "SELECT id, target, binding FROM conversations ORDER BY touched",
      )
      .all();
    const turns = db.query<{ question: string; answer: string; sources: string }, [number]>(
      "SELECT question, answer, sources FROM turns WHERE conversation=? ORDER BY seq",
    );
    const conversations = rows.map(({ id, target, binding }) => {
      check(Number.isSafeInteger(id) && id > 0 && id < Number.MAX_SAFE_INTEGER);
      const history: ChatMessage[] = [];
      for (const row of turns.all(id)) {
        const sources = references(JSON.parse(row.sources));
        history.push(Object.freeze({ role: "user", text: text(row.question, 8000) }));
        history.push(
          Object.freeze({
            role: "assistant",
            text: text(row.answer, 32768),
            ...(sources.length ? { sources } : {}),
          }),
        );
      }
      check(history.length);
      return {
        id,
        target: text(target, 1024),
        binding: text(binding, 1024),
        history: Object.freeze(history),
      };
    });
    check(meta.active === null || conversations.some((item) => item.id === meta.active));
    revision = meta.revision;
    return { active: meta.active, conversations };
  });

  /** 提交前复查整库修订。问答、最近访问顺序与当前会话指针一起提交或回滚。 */
  const write = db.transaction((event: JournalEvent, expected: number) => {
    check(
      db.run("UPDATE journal SET revision=revision+1 WHERE revision=?", [expected]).changes === 1,
    );
    const { id } = event;
    if (id !== null) {
      check(Number.isSafeInteger(id) && id > 0);
    }
    if (event.kind === "remove") {
      // Bun 还会统计级联删除的问答行，只核对顶层对话是否确实删除。
      check(db.query("DELETE FROM conversations WHERE id=? RETURNING id").get(id));
      db.run("UPDATE journal SET active=NULL WHERE active=?", [id]);
      return;
    }
    if (event.kind === "append") {
      db.run("INSERT OR IGNORE INTO conversations VALUES (?,?,?,?)", [
        id,
        text(event.target, 1024),
        text(event.binding, 1024),
        expected + 1,
      ]);
      check(
        db
          .query("SELECT 1 FROM conversations WHERE id=? AND binding=? AND target=?")
          .get(id, event.binding, event.target),
      );
      db.run("INSERT INTO turns(conversation,question,answer,sources) VALUES (?,?,?,?)", [
        id,
        text(event.question, 8000),
        text(event.answer, 32768),
        JSON.stringify(references(event.sources ?? [])),
      ]);
    }
    if (id !== null) {
      check(
        db.run("UPDATE conversations SET touched=? WHERE id=?", [expected + 1, id]).changes === 1,
      );
    }
    db.run("UPDATE journal SET active=?", [id]);
  });

  return {
    load,
    commit(event) {
      check(!closed && revision !== undefined);
      write.immediate(event, revision);
      revision++;
    },
    close() {
      if (!closed) {
        closed = true;
        db.close();
      }
    },
  };
}
