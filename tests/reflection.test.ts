import { expect, test } from "bun:test";

// 提案 P11 的合成走查。只在测试中运行，输入已由夹具标注根因，不读取任务日志。
type Evidence = Readonly<{
  owner: string;
  project: string;
  source: string;
  revision: number;
  task: string;
  kind: "correction" | "once" | "confirmed" | "cancelled";
  issue: string;
  remedy: string;
  allowed: boolean;
  expiresAt: number;
}>;

/** 在同一用户和项目范围内合并纠错，只返回待评估或待澄清的来源。 */
function review(rows: readonly Evidence[], owner: string, project: string, now: number) {
  // 先取最新修订再检查许可，否则撤销记录被过滤后，旧证据会重新生效。
  const latest = new Map<string, Evidence>();
  for (const row of rows) {
    if (row.owner !== owner || row.project !== project) {
      continue;
    }

    const previous = latest.get(row.source);
    if (!previous || row.revision > previous.revision) {
      latest.set(row.source, row);
    }
  }

  const groups = new Map<string, Evidence[]>();
  for (const row of latest.values()) {
    if (!row.allowed || row.expiresAt <= now || row.kind !== "correction") {
      continue;
    }

    const group = groups.get(row.issue) ?? [];
    group.push(row);
    groups.set(row.issue, group);
  }

  // 每个任务只算一次。纠错方向发生冲突时，即使有多数意见也要先澄清。
  return [...groups].flatMap(([issue, rows]) => {
    const tasks = new Set(rows.map((row) => row.task));
    const conflict = new Set(rows.map((row) => row.remedy)).size > 1;
    if (!conflict && tasks.size < 2) {
      return [];
    }

    return [
      {
        issue,
        action: conflict ? "clarify" : "evaluate",
        sources: rows.map(({ source, revision }) => ({ source, revision })),
      },
    ];
  });
}

const sample: Evidence = Object.freeze({
  owner: "fixture",
  project: "demo",
  source: "s1",
  revision: 1,
  task: "one",
  kind: "correction",
  issue: "timestamp-as-meeting",
  remedy: "ignore-header",
  allowed: true,
  expiresAt: 10,
});
const another = { ...sample, source: "s2", task: "two" };
const run = (...rows: Evidence[]) => review(rows, "fixture", "demo", 5);

test("P11 同一任务的重试不累积，明确约定、单次信息和取消不当作能力纠错", () => {
  for (const kind of ["once", "confirmed", "cancelled"] as const) {
    expect(run(sample, { ...another, kind })).toBeEmpty();
  }

  expect(run(sample, sample, { ...another, task: sample.task })).toBeEmpty();
  expect(run(sample, another)).toEqual([
    {
      issue: sample.issue,
      action: "evaluate",
      sources: [
        { source: "s1", revision: 1 },
        { source: "s2", revision: 1 },
      ],
    },
  ]);
});

test("P11 证据按用户、项目、根因和有效期隔离，撤销后旧版本不能复活", () => {
  for (const row of [
    { ...another, owner: "other" },
    { ...another, project: "other" },
    { ...another, issue: "ocr" },
    { ...another, expiresAt: 5 },
    { ...another, allowed: false },
  ]) {
    expect(run(sample, row)).toBeEmpty();
  }

  const withdrawn = { ...sample, revision: 2, allowed: false };
  expect(run(withdrawn, another, sample)).toBeEmpty();
});

test("P11 纠错方向冲突时保留来源待澄清，不按多数票发布", () => {
  const opposite = { ...sample, source: "s3", task: "three", remedy: "use-header" };
  const result = run(sample, another, opposite);

  expect(result[0]?.action).toBe("clarify");
  expect(result[0]?.sources).toHaveLength(3);
});
