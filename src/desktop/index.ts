import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ChatError } from "../chat/contracts";
import { createSession } from "../chat/session";
import { screenshot } from "../plugins/screenshot";
import { configuredModel } from "../providers/model";
import { capture } from "./capture";
import { createDock } from "./dock";
import { focusView } from "./focus";
import { BrowserWindow, events, GlobalShortcut, Screen, Tray, Utils } from "./host";
import { type Point, place } from "./layout";
import { asciiScript, panelActions, panelHtml, renderer } from "./panel";
import { roundWindow } from "./shape";
import { createTools } from "./tools";

const key = "Control+Alt+F9";
const tray = new Tray({ title: "Arc" });
const session = createSession(configuredModel());

let panel: BrowserWindow | undefined;
let selection: AbortController | undefined;
let demoRunning = false;
let exiting = false;

let dock: ReturnType<typeof createDock> | undefined;
let dockEnabled = true;
let quick = false;
let reading = false;
let ready = false;
let cursor: Point | undefined;
let frameKey = "";
const snip = screenshot(capture);
const tools = createTools((list) => {
  if (panel && ready && !exiting) {
    panel.webview.executeJavascript("window.arcTools(" + asciiScript(JSON.stringify(list)) + ")");
  }
  if (!exiting) {
    menu();
  }
});

/** 退出时先取消截图与模型请求，等待工具回收完毕。 */
async function quit() {
  if (exiting) {
    return;
  }

  exiting = true;
  selection?.abort();
  session.reset();
  GlobalShortcut.unregister(key);
  tray.remove();
  await tools.close();
  Utils.quit();
}

/** 先让原生 WebView 接收键盘输入，再把光标交给页面里的文本框。 */
function focus(win: BrowserWindow) {
  if (exiting || win !== panel) {
    return;
  }

  focusView(win.ptr);
  win.webview.executeJavascript(
    'if (!document.querySelector("dialog[open]")) { document.getElementById("input")?.focus(); }',
  );
}

/** 仅使用鼠标所在显示器的工作区。展开预览时沿用唤起时的位置。 */
function layout() {
  const point = cursor;
  const screen =
    (quick &&
      point &&
      Screen.getAllDisplays().find(
        ({ bounds: b }) =>
          point.x >= b.x && point.y >= b.y && point.x < b.x + b.width && point.y < b.y + b.height,
      )) ||
    Screen.getPrimaryDisplay();
  const scale = screen.scaleFactor || 1;
  const view = session.snapshot();
  const large = view.preview || view.running || reading;
  const size = quick
    ? { width: 398, height: large ? 428 : view.image ? 252 : view.status ? 186 : 148 }
    : { width: 458, height: 576 };
  const frame = place(screen.workArea, size, quick ? point : undefined, scale);
  const origin =
    quick && point
      ? (frame.x < point.x ? "right" : "left") + " " + (frame.y < point.y ? "bottom" : "top")
      : "right bottom";
  return { frame, scale, origin };
}

/** 只有交互状态切换时才调整原生窗口，流式文字更新不改变窗口几何。 */
function resize(win: BrowserWindow, animate = false) {
  const view = session.snapshot();
  if (view.running) {
    reading = true;
  } else if (!view.history.length) {
    reading = false;
  }
  const key = [
    quick,
    reading,
    !!view.preview,
    !!view.running,
    !!view.history.length,
    !!view.status,
    !!view.image,
  ].join();
  if (!animate && frameKey === key) {
    return;
  }
  frameKey = key;

  const { frame, scale, origin } = layout();
  const previous = win.frame;
  if (
    previous.width !== frame.width ||
    previous.height !== frame.height ||
    previous.x !== frame.x ||
    previous.y !== frame.y
  ) {
    win.setFrame(frame.x, frame.y, frame.width, frame.height);
  }
  roundWindow(win.ptr, frame, (quick ? 24 : 27) * scale);
  if (animate) {
    win.webview.executeJavascript("window.arcMode(" + quick + "," + JSON.stringify(origin) + ")");
  }
}

/** 框选期间隐藏两个入口，回填前核对工具与窗口仍有效。 */
async function selectArea(win: BrowserWindow, id: string) {
  if (selection || win !== panel || exiting || !tools.list().some((tool) => tool.id === id)) {
    return;
  }
  const job = new AbortController();
  selection = job;
  win.hide();
  dock?.show(false);
  try {
    const image = await tools.run(id, job.signal);
    if (image && win === panel && !job.signal.aborted) {
      session.attach(image);
    }
  } catch (error) {
    if (!job.signal.aborted && win === panel) {
      const text = error instanceof ChatError ? error.message : "截图已停止，请重试。";
      win.webview.executeJavascript("window.arcNotice(" + asciiScript(JSON.stringify(text)) + ")");
    }
  } finally {
    selection = undefined;
    if (win === panel && !exiting) {
      present(win);
    } else if (!exiting) {
      dock?.show(dockEnabled);
    }
  }
}

function present(win: BrowserWindow) {
  if (!ready || win !== panel || exiting || selection) {
    return;
  }
  dock?.show(dockEnabled && quick);
  resize(win, true);
  if (win.isMinimized()) {
    win.unminimize();
  }
  win.show();
  win.activate();
  focus(win);
}

/** 主面板和快捷框复用一个会话窗口，避免两个编辑器同时修改待确认的输入。 */
function show(nearCursor = false) {
  if (exiting || selection) {
    return;
  }

  quick = nearCursor;
  reading = false;
  cursor = quick ? Screen.getCursorScreenPoint() : undefined;
  if (panel) {
    present(panel);
    return;
  }

  const token = crypto.randomUUID().replaceAll("-", "");
  const win = new BrowserWindow({
    title: "Arc",
    html: panelHtml(token),
    sandbox: true,
    frame: layout().frame,
    titleBarStyle: "hidden",
    transparent: true,
    styleMask: { Resizable: false },
  });
  panel = win;
  const dom = "dom-ready-" + win.webview.id;
  const channel = "host-message-" + win.webview.id;
  const handle = panelActions(
    session,
    token,
    (id) => void selectArea(win, id),
    (action) => {
      if (action === "expand") {
        show(false);
      } else {
        win.close();
      }
    },
  );
  const message = (event: { data: { detail: unknown } }) => {
    if (win === panel && !selection && !exiting) {
      handle(event.data.detail);
    }
  };

  let detach: (() => void) | undefined;
  const loaded = () => {
    if (win !== panel || exiting) {
      return;
    }
    ready = true;
    detach?.();
    const render = renderer((js) => win.webview.executeJavascript(js));
    win.webview.executeJavascript(
      "window.arcTools(" + asciiScript(JSON.stringify(tools.list())) + ")",
    );
    detach = session.observe((view) => {
      if (!exiting && win === panel) {
        resize(win);
        render(view);
      }
    });
    present(win);
  };

  events.on(dom, loaded);
  events.on(channel, message);
  events.once("close-" + win.id, () => {
    events.off(dom, loaded);
    events.off(channel, message);
    detach?.();
    if (panel === win) {
      ready = false;
      panel = undefined;
      selection?.abort();
      session.closePanel();
      if (!exiting && !selection) {
        dock?.show(dockEnabled);
      }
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

/** 快捷工具可独立启停。禁用后不再出现对应按钮。 */
function menu() {
  const installed = tools.list().some((t) => t.id === snip.id);
  tray.setMenu([
    { type: "normal", label: "展开 Arc", action: "open" },
    { type: "normal", label: dockEnabled ? "隐藏右下角胶囊" : "显示右下角胶囊", action: "dock" },
    { type: "normal", label: installed ? "停用截图插件" : "启用截图插件", action: "capture" },
    { type: "normal", label: "演示会议草稿（合成）", action: "demo" },
    { type: "normal", label: "退出 Arc", action: "quit" },
  ]);
}

if (!tray.ptr || !GlobalShortcut.register(key, () => show(true))) {
  void quit();
} else {
  dock = createDock(session, () => show(false));
  tools.enable(snip);
  menu();
  tray.on("tray-clicked", (event) => {
    const { action } = (event as { data: { action: string } }).data;
    switch (action) {
      case "open":
        show(false);
        break;
      case "dock":
        dockEnabled = !dockEnabled;
        dock?.show(dockEnabled && (!panel || quick) && !selection);
        menu();
        break;
      case "capture":
        if (tools.list().some((t) => t.id === snip.id)) {
          void tools.disable(snip.id);
        } else {
          tools.enable(snip);
        }
        break;
      case "demo":
        void demonstrate();
        break;
      case "quit":
        void quit();
        break;
    }
  });
}
