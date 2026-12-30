import type { Expression, Watch } from "../capabilities";

/** 游戏和会议共用同一个定义。每次条件成立只持有自己的临时静音限制。 */
export function focus(condition: Watch): Expression {
  return {
    op: "define",
    name: "focus",
    body: {
      op: "during",
      condition,
      body: { op: "constrain", id: "notifications.quiet", version: 1 },
    },
  };
}
