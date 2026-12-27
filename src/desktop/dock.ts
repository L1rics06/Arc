import { readFileSync } from "node:fs";
import type { ChatSession } from "../chat/session";
import template from "./dock.html" with { type: "text" };
import { windowFonts } from "./fonts";
import { BrowserWindow, events, Screen } from "./host";
import { contour, place } from "./layout";
import { asciiScript } from "./panel";
import { roundWindow } from "./shape";

/** 常驻视图只接收忙闲状态和本地搭话示例，不能取得对话或选区。 */
export function createDock(session: ChatSession, expand: () => void, refreshMenu: () => void) {
  const token = crypto.randomUUID().replaceAll("-", "");
  const script = readFileSync("../Resources/app/dock.js", "utf8");
  const html = String(template)
    .replace(/[^\x00-\x7f]/gu, (p) => "&#" + p.codePointAt(0) + ";")
    .replaceAll("ARC_NONCE", token)
    .replace("/* DOCK_SCRIPT */", () => asciiScript(script));
  const screen = Screen.getPrimaryDisplay();
  const scale = screen.scaleFactor || 1;
  const frame = place(screen.workArea, { width: 338, height: 164 }, undefined, scale);
  const pill = place(screen.workArea, { width: 116, height: 40 }, undefined, scale);
  const win = new BrowserWindow({
    title: "Arc Dock",
    html,
    frame,
    sandbox: true,
    titleBarStyle: "hidden",
    transparent: true,
    hidden: true,
    activate: false,
    styleMask: { Resizable: false, UtilityWindow: true },
  });

  let visible = true;
  let ready = false;
  let last = "";
  let open = false;
  let revision = 0;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let detach: (() => void) | undefined;
  const channel = "host-message-" + win.webview.id;
  const execute = (js: string) => win.webview.executeJavascript(js);
  const fonts = windowFonts(execute);

  /** 保持右下角锚点不变，未展开部分允许点击下面的桌面。 */
  function clip(progress: number) {
    const height = pill.height + (frame.height - pill.height) * progress;
    const region = contour(frame, pill, "right bottom", false, height);
    roundWindow(win.ptr, region, region.radius, region.x, region.y);
  }

  win.hide();
  clip(0);

  function canPreview() {
    return ready && visible && !quiet && last !== "busy";
  }

  function bubble(next: boolean, immediate = false) {
    if (!ready || (next && !canPreview())) {
      return;
    }
    if (next) {
      fonts(String(template).replace(/[^\u3000-\u9fff\uff00-\uffef]/gu, "") + "30");
    }
    open = next;
    const args = [open, ++revision, pill.width, pill.height, immediate];
    execute("window.arcBubble(" + args.join(",") + ")");
  }

  function show(enabled: boolean) {
    visible = enabled;
    if (!ready) {
      return;
    }
    refreshMenu();
    bubble(false, true);
    if (enabled) {
      win.showInactive();
      win.setAlwaysOnTop(true);
      clip(0);
    } else {
      win.hide();
    }
  }

  /** 定时器跟随胶囊销毁，恢复后不补发错过的提示。 */
  function resume() {
    clearTimeout(quiet);
    quiet = undefined;
    refreshMenu();
  }

  function click(event: {
    data: { detail: { token?: string; action?: string; value?: unknown } };
  }) {
    const command = event.data.detail;
    if (!visible || command?.token !== token || !ready) {
      return;
    }

    const { action, value } = command;
    if (action === "shape" && value && typeof value === "object") {
      const step = value as { revision?: number; progress?: number };
      if (
        step.revision === revision &&
        typeof step.progress === "number" &&
        step.progress >= 0 &&
        step.progress <= 1
      ) {
        clip(step.progress);
      }
    } else if (action === "expand") {
      if (open) {
        bubble(false);
      }
      expand();
    } else if (action === "preview") {
      bubble(true);
    } else if (action === "dismiss" && open) {
      bubble(false);
    } else if (action === "quiet" && open) {
      bubble(false);
      quiet = setTimeout(resume, 30 * 60_000);
      refreshMenu();
    }
  }

  events.on(channel, click);
  events.once("dom-ready-" + win.webview.id, () => {
    fonts("Arc回答中已回答");
    ready = true;
    detach = session.observe((view) => {
      const next = view.running ? "busy" : view.status === "回答完成" ? "ready" : "idle";
      if (last !== next) {
        last = next;
        if (open && next === "busy") {
          bubble(false);
        }
        execute("window.arcState(" + JSON.stringify(next) + ")");
        refreshMenu();
      }
    });
    show(visible);
  });

  events.once("close-" + win.id, () => {
    ready = false;
    clearTimeout(quiet);
    detach?.();
    events.off(channel, click);
  });
  return { show, canPreview, preview: () => bubble(true), isQuiet: () => !!quiet, resume };
}
