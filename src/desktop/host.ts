// 仅导入 Electrobun 1.18.1 的桌面接口，避免初始化未使用的 3D 库。
export { BrowserWindow } from "../../node_modules/electrobun/dist/api/bun/core/BrowserWindow";
export { Tray } from "../../node_modules/electrobun/dist/api/bun/core/Tray";
export * as Utils from "../../node_modules/electrobun/dist/api/bun/core/Utils";
export { default as events } from "../../node_modules/electrobun/dist/api/bun/events/eventEmitter";
export { GlobalShortcut, Screen } from "../../node_modules/electrobun/dist/api/bun/proc/native";
