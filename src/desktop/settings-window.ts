import { readFileSync } from "node:fs";
import changelog from "../../CHANGELOG.md" with { type: "text" };
import { defaultPersona } from "../chat/persona";
import type { DisplayService } from "./display";
import { focusView } from "./focus";
import { windowFonts } from "./fonts";
import { BrowserWindow, events, Screen } from "./host";
import { place } from "./layout";
import { displayAt, windowDrag } from "./move";
import { asciiScript, panelHtml, panelLabels } from "./panel";
import type { SettingsView } from "./settings";
import template from "./settings.html" with { type: "text" };
import { roundWindow } from "./shape";

/** 独立设置窗口只接收自己的命令通道。关闭时先撤销页面资格，再隐藏可复用的原生窗口。 */
export function createSettingsWindow(
  display: DisplayService,
  command: (value: unknown) => void,
  opened: () => void,
  closed: () => void,
) {
  let window: BrowserWindow | undefined;
  let visible = false;
  let ready = false;
  let fonts: ReturnType<typeof windowFonts> | undefined;

  function hide() {
    if (visible) {
      visible = false;
      window?.hide();
      closed();
    }
  }

  function present(win: BrowserWindow) {
    if (!visible) {
      visible = true;
      opened();
    }
    if (win.isMinimized()) {
      win.unminimize();
    }
    win.show();
    win.activate();
    focusView(win.ptr);
  }

  /** 首次打开按鼠标所在工作区居中，重复打开只激活已有窗口。 */
  function open() {
    if (window) {
      if (ready) {
        present(window);
      }
      return;
    }

    const token = crypto.randomUUID().replaceAll("-", "");
    const { workArea: work, scaleFactor } = displayAt(Screen.getCursorScreenPoint());
    const frame = place(work, { width: 720, height: 630 }, undefined, scaleFactor);
    frame.x = work.x + Math.round((work.width - frame.width) / 2);
    frame.y = work.y + Math.round((work.height - frame.height) / 2);
    const win = new BrowserWindow({
      title: "Arc Settings",
      html: panelHtml(
        token,
        readFileSync("../Resources/app/settings.js", "utf8"),
        String(template),
      ),
      sandbox: true,
      frame,
      titleBarStyle: "hidden",
      hidden: true,
      activate: false,
      styleMask: { Resizable: false },
    });
    window = win;
    win.hide();
    roundWindow(win.ptr, frame, 20 * scaleFactor);
    const drag = windowDrag(win);
    const channel = "host-message-" + win.webview.id;
    const dom = "dom-ready-" + win.webview.id;
    let detachDisplay: (() => void) | undefined;
    const loaded = () => {
      if (win !== window) {
        return;
      }
      detachDisplay?.();
      detachDisplay = display.attach("settings", (js) => win.webview.executeJavascript(js));
      fonts = windowFonts((js) => win.webview.executeJavascript(js));
      fonts(
        panelLabels +
          String(template) +
          "当前版本" +
          changelog +
          defaultPersona.traits +
          "未注册成功点击重新录制请先在插件开关中启用截图与标注输入密钥并启用远程服务使用本机也可用核对地址和协议不能含密钥或查询参数请求地址保存并启用确认移除将断开当前模型保留历史和草稿" +
          "会根据问题提议检索" +
          "已保存使用默认切换到将开始新对话切回原模型可续聊未发送的草稿和附件会保留回答结束或停止后可以切换请选择已配置的模型或先配置选择后立即生效密钥由本机管理需旧记录不会发给新模型按下新的快捷键请加上不支持这个按键每次检索前可编辑关键词设置环境变量后重启可使用网页搜索自动简短学习轮",
      );
      ready = true;
      present(win);
    };
    const receive = (event: { data: { detail: unknown } }) => {
      const data = event.data.detail as {
        token?: unknown;
        action?: unknown;
        value?: unknown;
      } | null;
      if (!visible || win !== window || data?.token !== token) {
        return;
      }
      if (data.action === "drag") {
        drag(data.value, { ...frame, x: 0, y: 0 });
      } else if (data.action === "settings") {
        const kind = (data.value as { kind?: unknown } | null)?.kind;
        if (kind === "closed") {
          hide();
        } else if (kind !== "open") {
          command(data.value);
        }
      }
    };
    events.on(dom, loaded);
    events.on(channel, receive);
    events.once("close-" + win.id, () => {
      detachDisplay?.();
      events.off(dom, loaded);
      events.off(channel, receive);
      if (window === win) {
        window = undefined;
        ready = false;
        fonts = undefined;
        hide();
      }
    });
  }

  return {
    open,
    handle: () => window?.ptr ?? 0,
    conceal() {
      if (visible) {
        window?.hide();
      }
    },
    restore() {
      if (visible) {
        window?.show();
      }
    },
    update(view: SettingsView, first: boolean) {
      if (window && visible && ready) {
        const json = JSON.stringify(view);
        fonts?.(json);
        window.webview.executeJavascript(
          "window.arcSettings(" + asciiScript(json) + "," + first + ")",
        );
      }
    },
  };
}
