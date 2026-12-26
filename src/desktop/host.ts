// 限定 1.18.1 的实验适配层。聚合入口会连带初始化两个 3D 库。
export { BrowserWindow } from "../../node_modules/electrobun/dist/api/bun/core/BrowserWindow";
export { Tray } from "../../node_modules/electrobun/dist/api/bun/core/Tray";
export * as Utils from "../../node_modules/electrobun/dist/api/bun/core/Utils";
export { GlobalShortcut } from "../../node_modules/electrobun/dist/api/bun/proc/native";
export { default as events } from "../../node_modules/electrobun/dist/api/bun/events/eventEmitter";
