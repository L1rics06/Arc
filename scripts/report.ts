import { readdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const folder = process.argv[2];
if (!folder) throw Error("bun scripts/report.ts .lab/run-...");
const config = JSON.parse(readFileSync(join(folder, "environment.json"), "utf8"));
type Row = { time: number; elapsed: number; privateWS: number; totalWS: number; commit: number;
  handles: number; ticks: number; views: number; processes: number };
type Mark = { time: number; event: string; key?: boolean; ms?: number; restored?: boolean };
const round2 = (n: number) => Math.round(n * 100) / 100;
function summarize(rows: Row[]) {
  if (!rows.length) return null;
  const sorted = rows.map(r => r.privateWS).sort((a,b) => a-b);
  const peak = sorted.at(-1)!;
  const p95 = sorted[Math.ceil(rows.length * .95)-1]!;
  const first = rows[0]!, last = rows.at(-1)!;
  const ticks = last.ticks-first.ticks;
  const cpu = ticks / 100 / (last.elapsed-first.elapsed) / config.cores;
  return {
    samples: rows.length, medianMB: round2(sorted[Math.ceil(rows.length/2)-1]! / 1e6),
    p95MB: round2(p95 / 1e6), p95MiB: round2(p95 / 1048576), peakMB: round2(peak / 1e6),
    lastMB: round2(last.privateWS / 1e6), lastWSMB: round2(last.totalWS / 1e6),
    lastCommitMB: round2(last.commit / 1e6), lastHandles: last.handles,
    lastWebViews: last.views, lastProcesses: last.processes,
    cpuPercent: rows.length > 1 && rows.every(r => r.processes === first.processes)
      && ticks >= 0 ? Math.round(cpu*10000)/10000 : null,
  };
}

function load(path: string) {
  const csv = readFileSync(path, "utf8").trim().split(/\r?\n/).slice(1);
  const samples = new Map<number, Row>();
  for (const line of csv) {
    const [time, elapsed, , , ws, total, commit, handles, ticks] = line.split(",").map(Number);
    const row = samples.get(time!) ?? { time: time!, elapsed: elapsed!, privateWS: 0, totalWS: 0,
      commit: 0, handles: 0, ticks: 0, views: 0, processes: 0 };
    row.privateWS += ws!;
    row.totalWS += total!;
    row.commit += commit!;
    row.handles += handles!;
    row.ticks += ticks!;
    row.processes++;
    if (line.includes(",msedgewebview2,")) row.views++;
    samples.set(time!, row);
  }
  return [...samples.values()];
}

const results = [];
for (let round = 1; round <= config.rounds; round++) {
  const base = join(folder, String(round));
  if (!existsSync(base)) break;
  for (const mode of readdirSync(base)) {
    const dir = join(base, mode);
    if (!existsSync(join(dir, "processes.csv"))) continue;
    const rows = load(join(dir, "processes.csv"));
    const markers = join(dir, "events.jsonl");
    const events: Mark[] = existsSync(markers)
      ? readFileSync(markers, "utf8").trim().split(/\r?\n/).map(s => JSON.parse(s)) : [];
    const idle = ["empty","tray","cordis","native"].includes(mode);
    const begin = (events.find(e => e.event === "ready")?.time ?? rows[0]!.time) + config.warmup * 1000;
    const samples = idle ? rows.filter(r => r.time >= begin && r.time < begin + config.seconds*1000) : rows;
    const stages = events.filter(e => /^(discovered|one|hundred|released|round-\d+|passed|create|hidden|hot|closed|child|exit)$/.test(e.event));
    let start = 0;
    const inputs = [];
    const domOnly = [];
    for (const e of events) {
      if (e.event === "keypress") start = e.time;
      if (e.event === "dom-only" && start) domOnly.push(e.time-start);
      if (e.event === "input" && start) { inputs.push(e.time-start); start = 0; }
    }
    const count = (name: string) => events.filter(e => e.event === name).length;
    const result = {
      round, mode, ...summarize(samples), reminders: count("reminder"),
      shortcuts: count("shortcut"), inputs, domOnly, errors: count("error"), exits: count("exit"),
      stages: stages.map((e,i) => ({ stage: e.event, ms: e.ms,
        ...summarize(rows.filter(r => r.time >= e.time && r.time < (stages[i+1]?.time ?? Infinity))) })),
    };
    const { stages: _, ...overview } = result;
    console.log(JSON.stringify(overview));
    results.push(result);
  }
}
writeFileSync(join(folder, "summary.json"), JSON.stringify(results, null, 2));
if (process.argv.includes("--verify")) {
  const issues: string[] = [];
  for (let round = 1; round <= config.rounds; round++) {
    for (const mode of config.modes ?? []) {
      if (!results.some(r => r.mode === mode && r.round === round))
        issues.push(round + "/" + mode + " 缺失");
    }
  }
  for (const r of results) {
    const prefix = r.round + "/" + r.mode;
    if (r.errors || !r.samples || r.exits !== (r.mode === "cold" ? 2 : r.mode === "empty" ? 0 : 1))
      issues.push(prefix + " 未正常完成");
    if (r.reminders !== (r.mode === "empty" ? 0 : 1)) issues.push(prefix + " 提醒计数异常");
    if (r.mode === "restore" && !r.stages.some(s => s.stage === "passed"))
      issues.push(prefix + " 装卸验证未完成");
    if (r.mode === "panel" || r.mode === "cold") {
      const expected = r.mode === "panel" ? 3 : 1;
      if (r.shortcuts !== expected) issues.push(prefix + " 快捷键计数异常");
      if (r.inputs.length !== expected) issues.push(prefix + " 未获得全部输入回执");
    }
  }
  if (issues.length) {
    console.error(issues.join("\n"));
    process.exitCode = 1;
  }
}
