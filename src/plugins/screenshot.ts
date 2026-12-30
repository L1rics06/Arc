import type { SelectionTool } from "../contracts";

/** 仅响应用户点击或全局截图快捷键，两种入口都只返回本轮选区。 */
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
