type Mark = { time: number; event: string; restored?: boolean; trusted?: boolean };

// 只核对唤起链路，忽略并行的提醒与诊断事件。
export function verifyWake(mode: "panel" | "cold", events: readonly Mark[]): string[] {
  const first = ["keypress", "shortcut", "create", "native-key", "input"];
  const expected = mode === "cold" ? [...first, "closed"] : [
    ...first, "hidden", "keypress", "shortcut", "hot", "native-key", "input", "closed",
    ...first, "closed",
  ];
  const names = new Set([...first, "hot", "closed", "hidden"]);
  const actual = events.filter(e => names.has(e.event));
  const errors: string[] = [];
  if (actual.map(e => e.event).join() !== expected.join()) errors.push("唤起事件缺失、重复或乱序");
  let inputs = 0;
  let last = -Infinity;
  for (const e of actual) {
    if (!Number.isFinite(e.time) || e.time < last) errors.push("唤起时间无效");
    last = e.time;
    if (e.event !== "input") continue;
    if (e.trusted !== true) errors.push("缺少可信键盘输入");
    if (e.restored !== (inputs > 0)) errors.push("草稿状态不符");
    inputs++;
  }
  return errors;
}
