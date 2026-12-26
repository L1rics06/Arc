import { test, expect } from "bun:test";
import { verifyWake } from "../scripts/wake";

test("焦点验收拒绝 DOM 写入、重复回执、错序与未恢复草稿", () => {
  const cold = ["keypress", "shortcut", "create", "native-key", "input", "closed"];
  const panel = [...cold.slice(0,-1), "hidden", ...cold.map(e => e === "create" ? "hot" : e), ...cold];
  const marks = panel.map((event, time) => ({ time, event, trusted: true, restored: time > 4 }));
  expect(verifyWake("panel", marks)).toEqual([]);
  expect(verifyWake("panel", marks.filter(e => e.event !== "native-key"))).not.toEqual([]);
  expect(verifyWake("panel", [...marks, marks[4]!])).not.toEqual([]);
  expect(verifyWake("panel", marks.toReversed())).not.toEqual([]);
  expect(verifyWake("panel", marks.map(e => ({...e, restored:false})))).not.toEqual([]);
  expect(verifyWake("panel", marks.map(e => ({...e, trusted:false})))).not.toEqual([]);
});
