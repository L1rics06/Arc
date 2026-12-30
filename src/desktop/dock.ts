import { readFileSync } from "node:fs";
import type { ChatSession } from "../chat/session";
import type { DisplayService } from "./display";
import template from "./dock.html" with { type: "text" };
import { windowFonts } from "./fonts";
import { BrowserWindow, events, Screen } from "./host";
import { aroundPill, constrain, contour, type Point, place } from "./layout";
import { displayAt, windowDrag } from "./move";
import { asciiScript } from "./panel";
import { roundWindow } from "./shape";
import { hideFromTaskbar, pinWithoutFocus } from "./taskbar";

/** 常驻视图只接收忙闲状态和本地搭话示例，不能取得对话或选区。 */
export function createDock(
  session: ChatSession,
  expand: () => void,
  refreshMenu: () => void,
  display: DisplayService,
) {
  const token = crypto.randomUUID().replaceAll("-", "");
  const script = readFileSync("../Resources/app/dock.js", "utf8");
  const html = String(template)
    .replace(/[^\x00-\x7f]/gu, (p) => "&#" + p.codePointAt(0) + ";")
    .replaceAll("ARC_NONCE", token)
    .replace("/* DOCK_SCRIPT */", () => asciiScript(script));
  let screen = Screen.getPrimaryDisplay();
  const scale = screen.scaleFactor || 1;
  let frame = place(screen.workArea, { width: 338, height: 164 }, undefined, scale);
  let pill = place(screen.workArea, { width: 116, height: 40 }, undefined, scale);
  const win = new BrowserWindow({
    title: "Arc Dock",
    html,
    frame: { ...frame },
    sandbox: true,
    titleBarStyle: "hidden",
    transparent: true,
    hidden: true,
    activate: false,
    styleMask: { Resizable: false, UtilityWindow: true },
  });

  const drag = windowDrag(win);
  let visible = true;
  let ready = false;
  let last = "";
  let model = "";
  let open = false;
  let revision = 0;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let detachDisplay: (() => void) | undefined;
  let detach: (() => void) | undefined;
  const channel = "host-message-" + win.webview.id;
  const execute = (js: string) => win.webview.executeJavascript(js);
  const fonts = windowFonts(execute);

  function anchor() {
    return {
      width: pill.width,
      height: pill.height,
      offset: { x: pill.x - frame.x, y: pill.y - frame.y },
    };
  }

  /** 保持胶囊锚点不变，未展开部分允许点击下面的桌面。 */
  function clip(progress: number) {
    const height = pill.height + (frame.height - pill.height) * progress;
    const region = contour(frame, anchor(), "right bottom", false, height);
    roundWindow(win.ptr, region, region.radius, region.x, region.y);
  }

  // 胶囊不占任务栏按钮，与主面板交接时任务栏保持不动。
  hideFromTaskbar(win.ptr);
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
    const size = { width: frame.width, height: frame.height };
    const args = [open, ++revision, anchor(), size, immediate];
    execute("window.arcBubble(..." + JSON.stringify(args) + ")");
  }

  /** 松开时按目标屏重算工作区，给下一次展开留足空间。 */
  function pin(point?: Point) {
    screen = displayAt(point);
    const scale = screen.scaleFactor || 1;
    const work = screen.workArea;
    const base = place(work, { width: 116, height: 40 }, undefined, scale);
    pill = point
      ? constrain(work, { ...base, ...point, width: base.width, height: base.height })
      : base;
    const size = place(work, { width: 338, height: 164 }, undefined, scale);
    frame = aroundPill(work, size, pill);
    win.setFrame(frame.x, frame.y, frame.width, frame.height);
    bubble(false, true);
    clip(0);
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
      pinWithoutFocus(win.ptr);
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
    if (action === "drag") {
      const region = contour(
        frame,
        anchor(),
        "right bottom",
        false,
        open ? frame.height : pill.height,
      );
      const moved = drag(value, region);
      if (moved && value === "end") {
        if (open) {
          frame = { ...frame, x: moved.x, y: moved.y };
          pill = {
            ...pill,
            x: moved.x + region.width - pill.width,
            y: moved.y + region.height - pill.height,
          };
          bubble(true, true);
        } else {
          pin({ x: moved.box.x, y: moved.box.y });
        }
      }
    } else if (action === "shape" && value && typeof value === "object") {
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
    detachDisplay = display.attach("dock", execute);
    fonts("Arc回答中已回答");
    ready = true;
    detach = session.observe((view) => {
      const next = view.running ? "busy" : view.status === "回答完成" ? "ready" : "idle";
      const name = view.target.split(" · ", 1)[0]!;
      if (last !== next || model !== name) {
        model = name;
        last = next;
        if (open && next === "busy") {
          bubble(false);
        }
        execute("window.arcState(..." + asciiScript(JSON.stringify([next, name])) + ")");
        refreshMenu();
      }
    });
    show(visible);
  });

  events.once("close-" + win.id, () => {
    ready = false;
    clearTimeout(quiet);
    detach?.();
    detachDisplay?.();
    events.off(channel, click);
  });
  return {
    show,
    pin,
    position: () => ({ ...pill }),
    canPreview,
    preview: () => bubble(true),
    isQuiet: () => !!quiet,
    resume,
    handle: () => win.ptr,
  };
}
