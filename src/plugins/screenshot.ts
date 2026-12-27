import type { SelectionTool } from "../contracts";

/** 只在用户点击工具时调用宿主提供的单次选区能力。 */
export function screenshot(select: SelectionTool["select"]): SelectionTool {
  return Object.freeze({
    id: "capture",
    label: "截图",
    icon: "crop",
    apiVersion: 1,
    version: 1,
    trigger: "user",
    permission: "screen.selection",
    output: "image/png",
    select,
  });
}
