import type { Loaders } from "../contracts";
import { discover } from "./manifest";

export const catalog = discover(
  JSON.stringify([
    {
      id: "meeting.draft",
      version: 1,
      intent: "watch-meetings",
      permissions: ["meeting.read", "draft.propose"],
    },
  ]),
);

// 每版分别解析。同一能力在生效清单中仍然只有一个入口。
export const releases = Object.freeze([
  ...catalog,
  ...discover(JSON.stringify([{ ...catalog[0], version: 2 }])),
]);

// 入口由宿主静态绑定，外部清单不能指定执行路径。
export const loaders: Loaders = new Map([
  ["meeting.draft@1", async () => (await import("../plugins/meeting")).activate],
  ["meeting.draft@2", async () => (await import("../plugins/meeting-v2")).activate],
]);
