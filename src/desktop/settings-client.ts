import { createSettingsView } from "./settings-view";

// 独立页面只注册设置入口，禁止拖入外部网页替换本地内容。
window.arcSettings = createSettingsView();
window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", (event) => event.preventDefault());
