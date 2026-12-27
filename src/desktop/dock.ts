import type { ChatSession } from "../chat/session";
import template from "./dock.html" with { type: "text" };
import { windowFonts } from "./fonts";
import { BrowserWindow, events, Screen } from "./host";
import { place } from "./layout";
import { roundWindow } from "./shape";

/** 独立的小窗口只显示忙闲状态。收起后不把会话正文传给常驻视图。 */
export function createDock(session: ChatSession, expand: () => void) {
  const token = crypto.randomUUID().replaceAll("-", "");
  const html = String(template)
    .replace(/[^\x00-\x7f]/gu, (p) => "&#" + p.codePointAt(0) + ";")
    .replaceAll("ARC_NONCE", token);
  const screen = Screen.getPrimaryDisplay();
  const scale = screen.scaleFactor || 1;
  const frame = place(screen.workArea, { width: 116, height: 40 }, undefined, scale);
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
  let detach: (() => void) | undefined;
  const channel = "host-message-" + win.webview.id;

  function show(enabled: boolean) {
    visible = enabled;
    if (!ready) {
      return;
    }
    if (enabled) {
      win.showInactive();
      win.setAlwaysOnTop(true);
    } else {
      win.hide();
    }
  }

  function click(event: { data: { detail: { token?: string; action?: string } } }) {
    const command = event.data.detail;
    if (visible && command?.token === token && command.action === "expand") {
      expand();
    }
  }

  events.on(channel, click);
  events.once("dom-ready-" + win.webview.id, () => {
    const fonts = windowFonts((js) => win.webview.executeJavascript(js));
    fonts("Arc回答中已回答");
    ready = true;
    roundWindow(win.ptr, frame, frame.height / 2);
    detach = session.observe((view) => {
      const next = view.running ? "busy" : view.status === "回答完成" ? "ready" : "idle";
      if (last !== next) {
        last = next;
        win.webview.executeJavascript("window.arcState(" + JSON.stringify(next) + ")");
      }
    });
    show(visible);
  });

  events.once("close-" + win.id, () => {
    ready = false;
    detach?.();
    events.off(channel, click);
  });
  return { show };
}
