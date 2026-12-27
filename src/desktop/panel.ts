import { readFileSync } from "node:fs";
import type { SessionView } from "../chat/contracts";
import type { ChatSession } from "../chat/session";
import template from "./panel.html" with { type: "text" };

export const panelLabels =
  String(template).replace(/[^\u3000-\u9fff\uff00-\uffef…]/gu, "") +
  "Arc 0123456789 · 截图已回答回答中仅本轮前文张选区我";

/** Windows 宿主按单字节扩宽脚本。按 UTF-16 码元转义，保留中文与代理对。 */
export function asciiScript(script: string) {
  return script.replace(
    /[^\x00-\x7f]/g,
    (unit) => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

/** 内联本地构建的客户端，只有本窗口脚本可以发送带随机标识的事件。 */
export function panelHtml(
  token: string,
  client = readFileSync("../Resources/app/panel.js", "utf8"),
) {
  // Bun 按 text 导入原文，类型声明仍会把 .html 识别为 HTMLBundle。
  return String(template)
    .replace(/[^\x00-\x7f]/gu, (point) => "&#" + point.codePointAt(0) + ";")
    .replaceAll("ARC_NONCE", token)
    .replace("/* PANEL_SCRIPT */", () => asciiScript(client));
}

/** 大图仅在选区变更时跨过窗口边界，确认对话框复用已预览的图。 */
export function renderer(execute: (js: string) => void) {
  let previous: string | undefined;
  return (view: SessionView) => {
    const changed = previous !== view.image;
    previous = view.image;
    const json = JSON.stringify(view, function (key, value) {
      if (key === "image" && (!changed || this !== view)) {
        return undefined;
      }
      return value;
    });
    execute("window.arcUpdate(" + asciiScript(json) + "," + changed + ")");
  };
}

/** 直发只接受当前页面的文字和版本号，模型、历史、附件与高风险工具授权均由宿主持有。 */
export function panelActions(
  session: ChatSession,
  token: string,
  select: (id: string) => void,
  navigate?: (
    action: "expand" | "collapse" | "ready" | "settled" | "dismiss" | "drag",
    value: unknown,
  ) => void,
  loadGlyphs?: (text: string) => void,
) {
  return (payload: unknown) => {
    if (!payload || typeof payload !== "object") {
      return;
    }
    const cmd = payload as Record<string, unknown>;
    if (cmd.token !== token) {
      return;
    }

    const { action, value } = cmd;
    switch (action) {
      case "submit":
      case "review":
        if (value && typeof value === "object") {
          const { text, sequence } = value as Record<string, unknown>;
          if (typeof text === "string" && sequence === session.snapshot().sequence) {
            if (action === "review") {
              session.submit(text);
            } else {
              void session.send(text, sequence);
            }
          }
        }
        break;
      case "draft":
        if (typeof value === "string") {
          loadGlyphs?.(value);
          session.edit(value);
        }
        break;
      case "include":
      case "exclude":
        if (typeof value === "number") {
          session.revise(value, action === "include");
        }
        break;
      case "confirm":
      case "reject":
        if (typeof value === "number") {
          void session.decide(value, action === "confirm");
        }
        break;
      case "stop":
        if (typeof value === "number") {
          session.cancel(value);
        }
        break;
      case "background":
        if (typeof value === "boolean") {
          session.setBackground(value);
        }
        break;
      case "expand":
      case "drag":
      case "ready":
      case "settled":
      case "dismiss":
      case "collapse":
        navigate?.(action, value);
        break;
      case "tool":
        if (
          typeof value === "string" &&
          !session.snapshot().running &&
          !session.snapshot().preview
        ) {
          select(value);
        }
        break;
      case "remove":
        session.attach();
        break;
      case "reset":
        session.reset();
        break;
    }
  };
}
