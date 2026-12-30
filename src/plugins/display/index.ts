import type { DisplayPlugin } from "../../contracts";
import dock from "./dock.css" with { type: "text" };
import panel from "./panel.css" with { type: "text" };
import paper from "./paper.css" with { type: "text" };
import settings from "./settings.css" with { type: "text" };

/** 原桌面显示样式。主面板和快捷框共用一份样式表，窗口尺寸与点击范围由宿主决定。 */
export const classic: DisplayPlugin = {
  id: "classic",
  label: "夜幕",
  apiVersion: 1,
  styles: { panel, dock, settings },
  preview: { background: "#17191f", ink: "#f1f2f5", bubble: "#284866" },
};

/** 浅色实现复用原有布局，覆盖配色、消息排版和阅读区间距。 */
export const reading: DisplayPlugin = {
  id: "paper",
  label: "纸页",
  preview: { background: "#faf9f5", ink: "#202d2b", bubble: "#dcece6" },
  apiVersion: 1,
  styles: {
    panel: panel + paper,
    dock: dock + paper,
    settings: settings + paper,
  },
};
