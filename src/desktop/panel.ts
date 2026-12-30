import { readFileSync } from "node:fs";
import type { SessionView } from "../chat/contracts";
import type { ChatSession } from "../chat/session";
import { messageHasLink } from "./markdown-parser";
import template from "./panel.html" with { type: "text" };

export const panelLabels =
  String(template).replace(/[^\u3000-\u9fff\uff00-\uffef…]/gu, "") +
  // 补充模板之外的动态文案：聊天状态行，以及记忆页、看屏流程里客户端拼出的提示。
  "Arc 0123456789 ·× 截图已回答回答中仅本轮前文张选区我未知尺寸" +
  "　了人例偏准划包原含好如括推摘数既是期条来构概母每测源画目私符绑英解述间隔页；" +
  "记忆观察择应意始程名钟立即检之按所被浏器签保存运行录成删清空无法撤暂留请支持片否单件路径任务管详细信息秒到首继续起分析下次检查" +
  // 桌面观察的同意说明，以及粘贴图片时客户端拼出的状态行。
  "己遮住里何尝试计费剪读取失败收起附件选项问这张图或直接回车让解释";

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
  page = String(template),
) {
  // Bun 按 text 导入原文，类型声明仍会把 .html 识别为 HTMLBundle。
  return page
    .replace(/[^\x00-\x7f]/gu, (point) => "&#" + point.codePointAt(0) + ";")
    .replaceAll("ARC_NONCE", token)
    .replace("/* PANEL_SCRIPT */", () => asciiScript(client));
}

/** 大图仅在选区变更时跨过窗口边界，确认对话框复用已预览的图。 */
export function renderer(execute: (js: string) => void) {
  let previous: string | undefined;
  let history: SessionView["history"] | undefined;
  return (view: SessionView) => {
    const changed = previous !== view.image;
    previous = view.image;
    // 完整记录可跨很多轮，流式片段只发送正在生成的内容，不重复序列化此前的问答。
    const reuse = !!view.running && history === view.history;
    history = view.history;
    const json = JSON.stringify(view, function (key, value) {
      if (key === "history" && reuse) {
        return undefined;
      }
      if (key === "image" && (!changed || this !== view)) {
        return undefined;
      }
      return value;
    });
    execute("window.arcUpdate(" + asciiScript(json) + "," + changed + ")");
  };
}

/** 页面只提交问题、手动附件和确认结果。看屏和检索提议由 Agent 决定。 */
export function panelActions(
  session: ChatSession,
  token: string,
  select: (id: string) => void,
  navigate?: (
    action: "browse" | "expand" | "collapse" | "ready" | "settled" | "dismiss" | "drag",
    value: unknown,
  ) => void,
  loadGlyphs?: (text: string) => void,
  settings?: (command: unknown) => void,
  paste?: (data: unknown) => void,
  openSource?: (url: string) => void,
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
        if (cmd.conversation === session.snapshot().conversation && typeof value === "string") {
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
      case "screenDecide":
        // 授权结果只转发请求标识和布尔值，缺省与非法值都按拒绝处理。
        if (value && typeof value === "object") {
          const { id, allow } = value as Record<string, unknown>;
          if (typeof id === "number" && session.snapshot().screenRequest?.id === id) {
            void session.decideScreen(id, allow === true);
          }
        }
        break;
      case "stop":
        if (typeof value === "number") {
          session.cancel(value);
        }
        break;
      case "settings":
        settings?.(value);
        break;
      case "browse":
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
          cmd.conversation === session.snapshot().conversation &&
          !session.snapshot().searchRequest &&
          !session.snapshot().running &&
          !session.snapshot().screenRequest &&
          !session.snapshot().preview
        ) {
          select(value);
        }
        break;
      case "paste":
        // 粘贴的图片只交给宿主校验，忙碌或待确认时与选区工具一样不接受新附件。
        if (
          typeof value === "string" &&
          cmd.conversation === session.snapshot().conversation &&
          !session.snapshot().searchRequest &&
          !session.snapshot().running &&
          !session.snapshot().screenRequest &&
          !session.snapshot().preview
        ) {
          paste?.(value);
        }
        break;
      case "remove":
        if (cmd.conversation === session.snapshot().conversation) {
          session.attach();
        }
        break;
      case "searchDecide":
        if (value && typeof value === "object") {
          const { id, query } = value as Record<string, unknown>;
          if (typeof id === "number") {
            void session.decideSearch(id, typeof query === "string" ? query : undefined);
          }
        }
        break;
      case "link":
        // 只允许点击本条消息中实际存在的 HTTPS 地址，页面不能借链接入口启动本地程序。
        if (value && typeof value === "object") {
          const { message, url } = value as Record<string, unknown>;
          const view = session.snapshot();
          if (
            cmd.conversation === view.conversation &&
            typeof message === "number" &&
            typeof url === "string" &&
            url.length <= 4096
          ) {
            const target = URL.parse(url);
            const text = view.history[message]?.text;
            if (
              target?.protocol === "https:" &&
              !target.username &&
              !target.password &&
              text &&
              messageHasLink(text, url)
            ) {
              openSource?.(target.href);
            }
          }
        }
        break;
      case "source":
        if (value && typeof value === "object") {
          const { message, index } = value as Record<string, unknown>;
          const view = session.snapshot();
          if (
            cmd.conversation === view.conversation &&
            typeof message === "number" &&
            typeof index === "number"
          ) {
            const url = view.history[message]?.sources?.[index]?.url;
            if (url && URL.parse(url)?.protocol === "https:") {
              openSource?.(url);
            }
          }
        }
        break;
      case "reset":
      case "switch":
      case "delete":
        if (cmd.conversation !== session.snapshot().conversation) {
          return;
        }
        if (action === "reset") {
          session.switchConversation();
        } else if (typeof value === "number") {
          if (action === "delete") {
            session.removeConversation(value);
          } else {
            session.switchConversation(value);
          }
        }
        break;
    }
  };
}
