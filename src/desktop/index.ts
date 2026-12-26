import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { focusView } from "./focus";
import { BrowserWindow, events, GlobalShortcut, Tray, Utils } from "./host";
import { html } from "./panel";

const key = "Control+Alt+F9";
const tray = new Tray({ title: "Arc" });

let panel: BrowserWindow | undefined;
let demoRunning = false;
let exiting = false;

function quit() {
  if (exiting) {
    return;
  }

  exiting = true;
  GlobalShortcut.unregister(key);
  tray.remove();
  Utils.quit();
}

/** 先让原生 WebView 接收键盘输入，再把光标交给页面里的文本框。 */
function focus(win: BrowserWindow) {
  if (exiting || win !== panel) {
    return;
  }

  focusView(win.ptr);
  win.webview.executeJavascript('document.querySelector("input")?.focus()');
}

/** 复用已有面板。新窗口等页面就绪后再聚焦，以免输入框还未创建。 */
function show() {
  if (exiting) {
    return;
  }

  if (panel) {
    if (panel.isMinimized()) {
      panel.unminimize();
    }
    panel.show();
    focus(panel);
    return;
  }

  const win = new BrowserWindow({
    title: "Arc",
    html,
    sandbox: true,
    frame: { x: 160, y: 180, width: 480, height: 230 },
  });
  panel = win;

  // 窗口可能在页面就绪前被关闭。清理旧监听，并避免迟到的关闭事件清空新窗口。
  const dom = "dom-ready-" + win.webview.id;
  const ready = () => focus(win);
  events.once(dom, ready);
  events.once("close-" + win.id, () => {
    events.off(dom, ready);
    if (panel === win) {
      panel = undefined;
    }
  });

  win.activate();
}

/** 按需加载合成演示，连续点击菜单时只运行一次。 */
async function demonstrate() {
  if (demoRunning || exiting) {
    return;
  }

  demoRunning = true;
  try {
    const url = pathToFileURL(resolve("../Resources/app/demo.js"));
    const core: typeof import("../demo") = await import(url.href);
    const lines = await core.demonstrate();

    if (!exiting) {
      await Utils.showMessageBox({
        title: "Arc · 合成会议演示",
        message: lines.join("\n"),
        buttons: ["关闭"],
      });
    }
  } catch {
    if (!exiting) {
      await Utils.showMessageBox({ type: "error", message: "合成演示未完成，未创建日程。" });
    }
  } finally {
    demoRunning = false;
  }
}

if (!tray.ptr || !GlobalShortcut.register(key, show)) {
  quit();
} else {
  tray.setMenu([
    { type: "normal", label: "打开 Arc", action: "open" },
    { type: "normal", label: "演示会议草稿（合成）", action: "demo" },
    { type: "normal", label: "退出 Arc", action: "quit" },
  ]);

  tray.on("tray-clicked", (event) => {
    const { action } = (event as { data: { action: string } }).data;

    if (action === "open") {
      show();
    }
    if (action === "demo") {
      void demonstrate();
    }
    if (action === "quit") {
      quit();
    }
  });
}
