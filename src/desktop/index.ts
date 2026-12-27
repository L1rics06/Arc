import "./dpi";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ChatError } from "../chat/contracts";
import { createSession } from "../chat/session";
import { screenshot } from "../plugins/screenshot";
import { capture } from "./capture";
import { configureDeepSeek, savedDeepSeekKey } from "./credentials";
import { createDock } from "./dock";
import { focusView } from "./focus";
import { windowFonts } from "./fonts";
import { BrowserWindow, events, GlobalShortcut, Screen, Tray, Utils } from "./host";
import { aroundPill, contour, fitQuick, type Point, place } from "./layout";
import { displayAt, windowDrag } from "./move";
import { asciiScript, panelActions, panelHtml, panelLabels, renderer } from "./panel";
import {
  type ModelId,
  modelCatalog,
  modelOptions,
  preferenceStore,
  type SettingsView,
  switches,
} from "./settings";
import { roundWindow } from "./shape";
import { createTools } from "./tools";

const key = "Control+Alt+F9";
const tray = new Tray({ title: "Arc" });
const store = preferenceStore();
const preferences = store.read();
let savedKey = process.env.DEEPSEEK_API_KEY === undefined ? savedDeepSeekKey() : undefined;
let catalog = modelCatalog(process.env, savedKey, preferences.model);
let selected = catalog.initial;
const session = createSession(selected && catalog.models.get(selected));
session.setBackground(preferences.switches.background ?? true);
let openSettings = false;
let settingsNotice = "";
let settingsFonts: ReturnType<typeof windowFonts> | undefined;

let panel: BrowserWindow | undefined;
let selection: AbortController | undefined;
let demoRunning = false;
let exiting = false;

let dock: ReturnType<typeof createDock> | undefined;
let dockEnabled = preferences.switches.dock ?? true;
let quick = false;
let reading = false;
let ready = false;
let cursor: Point | undefined;
let surface: ReturnType<typeof layout> | undefined;
let closing: "close" | "switch" | undefined;
let targetHeight = 0;
let revision = 0;
let settle: ReturnType<typeof setTimeout> | undefined;
const snip = screenshot(capture);
const tools = createTools((list) => {
  if (panel && ready && !exiting) {
    panel.webview.executeJavascript("window.arcTools(" + asciiScript(JSON.stringify(list)) + ")");
    syncSettings();
  }
  if (!exiting) {
    menu();
  }
});

// 宿主把开关绑定到实际功能。新增能力沿用相同的设置页、存储和命令校验。
const options = switches([
  {
    id: "background",
    group: "general",
    icon: "background",
    label: "关窗后继续回答",
    hint: "收起面板后继续生成，完成时胶囊会提示。",
    read: () => session.snapshot().background,
    apply: session.setBackground,
  },
  {
    id: "dock",
    group: "general",
    icon: "dock",
    label: "显示桌面胶囊",
    hint: "关闭后仍可用快捷键或托盘打开 Arc。",
    read: () => dockEnabled,
    apply(enabled) {
      dockEnabled = enabled;
      dock?.show(enabled && (!surface || quick) && !selection);
      menu();
    },
  },
  {
    id: snip.id,
    group: "capabilities",
    icon: "crop",
    label: "截图与标注",
    hint: "手动框选并标注画面，仅作为本轮附件。",
    read: () => tools.enabled(snip.id),
    async apply(enabled) {
      if (enabled) {
        tools.enable(snip);
      } else {
        await tools.disable(snip.id);
      }
    },
  },
]);

/** 只发送脱敏视图。插件卸载后保留开关，方便用户随时恢复。 */
function syncSettings(open = false) {
  if (!panel || !ready || exiting) {
    return;
  }
  const view: SettingsView = {
    switches: options.list(),
    models: modelOptions(catalog.models, selected),
    managedKey: process.env.DEEPSEEK_API_KEY !== undefined,
    notice: settingsNotice,
  };
  settingsFonts?.(
    JSON.stringify(view) +
      "切换到将清空当前对话未发送的草稿和附件会保留回答结束或停止后可以切换请选择已配置的模型或先配置选择后立即生效密钥由本机管理需开始新对话旧记录不会发给新模型",
  );
  panel.webview.executeJavascript(
    "window.arcSettings(" + asciiScript(JSON.stringify(view)) + "," + open + ")",
  );
}

function saveSettings() {
  settingsNotice = store.save(preferences.model, options.list())
    ? ""
    : "暂时无法保存，更改仅在本次运行有效。";
  syncSettings();
}

/** 设置页与托盘共用同一入口。切换前复核会话版本，避免迟到的回调清空新一轮问答。 */
async function updateSettings(command: unknown) {
  if (!command || typeof command !== "object" || exiting) {
    return;
  }
  const { kind, id, enabled, sequence, clear } = command as Record<string, unknown>;
  if (kind === "open") {
    if (selection || session.snapshot().preview) {
      return;
    }
    if (panel && ready && surface && !quick && !closing) {
      syncSettings(true);
    } else {
      openSettings = true;
      show(false);
    }
    return;
  }
  if (kind === "toggle") {
    if (await options.change(id, enabled)) {
      saveSettings();
    }
    return;
  }
  if (kind === "key") {
    await setupDeepSeek();
    return;
  }
  if (kind === "model" && typeof id === "string" && id !== selected) {
    const target = catalog.models.get(id as ModelId);
    const view = session.snapshot();
    if (
      !target ||
      selection ||
      view.running ||
      view.preview ||
      sequence !== view.sequence ||
      !session.useModel(target, clear === true)
    ) {
      settingsNotice = "会话状态已改变，请重新选择模型。";
      syncSettings();
      return;
    }
    selected = id as ModelId;
    preferences.model = selected;
    saveSettings();
  }
}

/** 退出时先取消截图与模型请求，等待工具回收完毕。 */
async function quit() {
  if (exiting) {
    return;
  }

  exiting = true;
  clearTimeout(settle);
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

/** 快捷框按最大阅读高度选边。其后只调整可见区域，避免确认或回填截图时突然翻到指针另一侧。 */
function layout() {
  const anchor = dock?.position();
  const point = quick ? cursor : anchor;
  const screen = displayAt(point);
  const scale = screen.scaleFactor || 1;
  const work = screen.workArea;
  const size = quick ? { width: 398, height: 428 } : { width: 458, height: 576 };
  const initial = place(work, size, quick ? point : undefined, scale);
  const box = !quick && anchor ? anchor : place(work, { width: 116, height: 40 }, undefined, scale);
  const frame = quick ? initial : aroundPill(work, initial, box);
  const pill = {
    width: box.width,
    height: box.height,
    offset: quick ? undefined : { x: box.x - frame.x, y: box.y - frame.y },
  };
  const origin =
    quick && point
      ? (frame.x < point.x ? "right" : "left") + " " + (frame.y < point.y ? "bottom" : "top")
      : "right bottom";
  return { frame, scale, origin, pill, quick };
}

/** 只按宿主布局调整原生点击范围，不让动画中间帧裁掉已展开的界面。 */
function clip(win: BrowserWindow, current: ReturnType<typeof layout>, height: number) {
  const { frame, pill, origin, quick } = current;
  const region = contour(frame, pill, origin, quick, height);
  roundWindow(win.ptr, region, region.radius, region.x, region.y);
}

/** 首次显示和后续伸缩使用同一布局。完整面板始终保留标题栏的原生显示空间。 */
function dimensions(current: ReturnType<typeof layout>) {
  const view = session.snapshot();
  if (view.running) {
    reading = true;
  } else if (!view.history.length) {
    reading = false;
  }
  const { frame, scale, quick } = current;
  const full = !quick || reading || !!view.preview;
  const height = full
    ? frame.height
    : Math.min(frame.height, Math.ceil((view.image ? 252 : view.status ? 186 : 148) * scale));
  return { full, height };
}

/** 仅在目标尺寸变化时更新弹簧，流式回答不会重复启动动画。 */
function resize(win: BrowserWindow, reset = false) {
  if (!surface || closing) {
    return;
  }
  const { frame, origin, pill, quick } = surface;
  const { full, height } = dimensions(surface);
  if (!reset && height === targetHeight) {
    return;
  }

  // 展开前一次给足空间。快捷框缩小时先保留起始高度，等动画结束再收窄点击区域。
  const extent = reset ? height : Math.max(height, targetHeight);
  clip(win, surface, extent);
  targetHeight = height;
  const mode = {
    quick,
    full,
    height,
    origin,
    pill,
    size: { width: frame.width, height: frame.height },
    revision: ++revision,
  };
  win.webview.executeJavascript("window.arcMode(" + JSON.stringify(mode) + "," + reset + ")");

  // WebView 暂停渲染时仍能释放透明区域，切换窗口后旧定时器不能修改新布局。
  clearTimeout(settle);
  if (extent > height) {
    settle = setTimeout(() => {
      if (surface && win === panel && !closing && mode.revision === revision && !exiting) {
        clip(win, surface, height);
      }
    }, 1100);
  }
}

/** 交接前先回到胶囊大小。改向或重新唤起时，旧回调不能关闭新面板。 */
function dismiss(win: BrowserWindow, reason: "close" | "switch") {
  if (!surface || closing === reason) {
    return;
  }
  closing = reason;
  clearTimeout(settle);
  win.webview.executeJavascript("window.arcHide(" + ++revision + ")");
}

/** 框选期间隐藏两个入口，回填前核对工具与窗口仍有效。 */
async function selectArea(win: BrowserWindow, id: string) {
  if (
    selection ||
    closing ||
    !surface ||
    win !== panel ||
    exiting ||
    !tools.list().some((tool) => tool.id === id)
  ) {
    return;
  }
  const job = new AbortController();
  selection = job;
  clearTimeout(settle);
  surface = undefined;
  revision++;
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

/** 隐藏时就设置目标区域。胶囊到面板的过渡由页面透明裁剪完成。 */
function present(win: BrowserWindow) {
  if (!ready || win !== panel || exiting || selection) {
    return;
  }

  const next = layout();
  const { frame } = next;
  // 最小化期间 WebView 会暂停动画帧，先恢复再切换入口。
  if (win.isMinimized()) {
    win.unminimize();
  }
  if (surface && (surface.quick !== next.quick || !sameFrame(surface.frame, frame))) {
    dismiss(win, "switch");
    return;
  }

  const reset = !surface;
  surface = next;
  closing = undefined;
  if (reset && !sameFrame(win.frame, frame)) {
    win.setFrame(frame.x, frame.y, frame.width, frame.height);
  }

  // Windows 重新置顶胶囊时可能抢走焦点，最后再激活编辑器。
  dock?.show(dockEnabled && quick);
  if (reset) {
    clip(win, next, dimensions(next).height);
  }

  // Windows 显示窗口时可能重置区域，随后由 resize 写入完整的目标范围。
  win.show();
  if (!reset) {
    win.activate();
  }

  targetHeight = 0;
  resize(win, reset);
  focus(win);
}

function sameFrame(a: BrowserWindow["frame"], b: BrowserWindow["frame"]) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** 只接收当前窗口、当前动画的回调。切换入口时保留同一个编辑器和草稿。 */
function navigate(win: BrowserWindow, action: string, value: unknown) {
  if (action === "ready" && !ready) {
    ready = true;
    present(win);
  } else if (action === "expand") {
    show(false);
  } else if (action === "dismiss") {
    dismiss(win, "close");
  } else if (action === "settled" && value === revision && surface && !closing) {
    clearTimeout(settle);
    clip(win, surface, targetHeight);
    if (openSettings && !quick) {
      openSettings = false;
      syncSettings(true);
    }
  } else if (action === "collapse" && value === revision && closing) {
    // Windows 宿主销毁原生容器与异步移除 WebView 存在竞态。收起只隐藏同一个编辑器，退出时释放。
    win.hide();
    surface = undefined;
    if (closing === "switch") {
      present(win);
    } else {
      closing = undefined;
      session.closePanel();
      dock?.show(dockEnabled);
    }
  }
}

/** 主面板和快捷框复用一个会话窗口，避免两个编辑器同时修改待确认的输入。 */
function show(nearCursor = false) {
  if (exiting || selection) {
    return;
  }

  quick = nearCursor;
  if (quick) {
    openSettings = false;
  }
  reading = false;
  cursor = quick ? Screen.getCursorScreenPoint() : undefined;
  // 用户可在面板外完成首次设置。只在会话为空时发现新凭据，已有对话保留原服务。
  const view = session.snapshot();
  if (
    !savedKey &&
    process.env.DEEPSEEK_API_KEY === undefined &&
    !preferences.model &&
    !surface &&
    !view.history.length &&
    !view.running &&
    !view.draft &&
    !view.preview
  ) {
    const saved = savedDeepSeekKey();
    if (saved) {
      savedKey = saved;
      catalog = modelCatalog(process.env, saved);
      const next = catalog.initial && catalog.models.get(catalog.initial);
      if (next && session.useModel(next)) {
        selected = catalog.initial;
      }
    }
  }

  if (panel) {
    present(panel);
    return;
  }

  const token = crypto.randomUUID().replaceAll("-", "");
  const initial = layout();
  const win = new BrowserWindow({
    title: "Arc",
    html: panelHtml(token),
    sandbox: true,
    frame: { ...initial.frame },
    titleBarStyle: "hidden",
    transparent: true,
    hidden: true,
    activate: false,
    styleMask: { Resizable: false },
  });

  // 原生宿主在创建 WebView 期间仍可能短暂显示 HWND。尽早隐藏并设好首帧裁剪。
  win.hide();
  clip(win, initial, dimensions(initial).height);
  panel = win;

  const dom = "dom-ready-" + win.webview.id;
  const channel = "host-message-" + win.webview.id;
  const fonts = windowFonts((js) => win.webview.executeJavascript(js));
  settingsFonts = fonts;
  const drag = windowDrag(win);
  const handle = panelActions(
    session,
    token,
    (id) => void selectArea(win, id),
    (action, value) => {
      if (action !== "drag") {
        navigate(win, action, value);
        return;
      }
      if (!surface || closing) {
        return;
      }

      const { frame, pill, origin, quick } = surface;
      const region = contour(frame, pill, origin, quick, targetHeight);
      const moved = drag(value, region);
      if (!moved) {
        return;
      }
      frame.x = moved.x;
      frame.y = moved.y;
      if (value !== "end") {
        return;
      }

      if (quick) {
        const fit = fitQuick(moved.work, frame, moved.box, origin);
        if (sameFrame(frame, fit.frame) && fit.origin === origin) {
          return;
        }
        surface.frame = fit.frame;
        surface.origin = fit.origin;
        win.setPosition(fit.frame.x, fit.frame.y);
        clip(win, surface, targetHeight);
      } else {
        // 主面板随手移动后，收起到它的新右下角。快捷框独立移动。
        dock?.pin({
          x: frame.x + frame.width - pill.width,
          y: frame.y + frame.height - pill.height,
        });
        pill.offset = { x: frame.width - pill.width, y: frame.height - pill.height };
      }
      targetHeight = 0;
      resize(win);
    },
    fonts,
    (command) => {
      if (ready && surface && !closing) {
        void updateSettings(command);
      }
    },
  );
  const message = (event: { data: { detail: unknown } }) => {
    // 隐藏期间拒绝迟到的交互。首次就绪消息仍需要进入，以完成首次展示。
    if (win === panel && (!ready || surface) && !selection && !exiting) {
      handle(event.data.detail);
    }
  };

  let detach: (() => void) | undefined;
  const loaded = () => {
    if (win !== panel || exiting) {
      return;
    }
    fonts(panelLabels);
    detach?.();
    const render = renderer((js) => win.webview.executeJavascript(js));
    win.webview.executeJavascript(
      "window.arcTools(" + asciiScript(JSON.stringify(tools.list())) + ")",
    );
    let previousAnswer = "";
    detach = session.observe((view) => {
      if (!exiting && win === panel) {
        const answer = view.running?.answer ?? "";
        if (previousAnswer && answer.startsWith(previousAnswer)) {
          // 流式追加时只查找新增字形，不重复扫描整段对话。
          fonts(answer.slice(previousAnswer.length));
        } else {
          fonts(view.target + view.draft + answer);
          for (const message of view.history) {
            fonts(message.text);
          }
        }
        previousAnswer = answer;
        fonts(view.status);
        resize(win);
        render(view);
      }
    });
    win.webview.executeJavascript("window.arcReady()");
  };

  events.on(dom, loaded);
  events.on(channel, message);
  events.once("close-" + win.id, () => {
    events.off(dom, loaded);
    events.off(channel, message);
    detach?.();
    if (panel === win) {
      settingsFonts = undefined;
      clearTimeout(settle);
      ready = false;
      surface = undefined;
      closing = undefined;
      panel = undefined;
      selection?.abort();
      session.closePanel();
      if (!exiting && !selection) {
        dock?.show(dockEnabled);
      }
    }
  });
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

/** 密钥只进入系统凭据窗口，模型页面和托盘都无法取得原文。 */
async function setupDeepSeek() {
  if (process.env.DEEPSEEK_API_KEY !== undefined) {
    await Utils.showMessageBox({ title: "Arc", message: "DeepSeek 密钥由环境变量管理。" });
    return;
  }
  const view = session.snapshot();
  if (view.history.length || view.running || view.preview || selection) {
    await Utils.showMessageBox({
      title: "Arc · 设置 DeepSeek",
      message: "请先结束当前请求或预览。有历史记录时，请点加号开始新对话后再切换模型。",
    });
    return;
  }

  try {
    if (configureDeepSeek()) {
      savedKey = savedDeepSeekKey();
      catalog = modelCatalog(process.env, savedKey);
      const model = catalog.models.get("deepseek-flash");
      if (!model || !session.useModel(model)) {
        throw new Error("凭据未生效");
      }
      preferences.model = selected = "deepseek-flash";
      saveSettings();
      if (!surface) {
        show(false);
      }
    }
  } catch {
    await Utils.showMessageBox({
      type: "error",
      title: "Arc · 设置 DeepSeek",
      message: "未能配置 DeepSeek，请检查密钥格式和 Windows 凭据管理器。",
    });
  }
}

/** 快捷工具可独立启停。禁用后不再出现对应按钮。 */
function menu() {
  if (exiting) {
    return;
  }
  const installed = tools.enabled(snip.id);
  const quiet = dock?.isQuiet();
  tray.setMenu([
    { type: "normal", label: "展开 Arc", action: "open" },
    { type: "normal", label: "设置…", action: "settings" },
    { type: "normal", label: "移回右下角", action: "reset-position" },
    { type: "normal", label: "设置 DeepSeek…", action: "deepseek" },
    {
      type: "normal",
      label: quiet ? "结束安静时段" : "预览主动搭话气泡",
      action: quiet ? "resume" : "bubble",
      enabled: quiet || !!dock?.canPreview(),
    },
    { type: "normal", label: dockEnabled ? "隐藏胶囊" : "显示胶囊", action: "dock" },
    { type: "normal", label: installed ? "停用截图插件" : "启用截图插件", action: "capture" },
    { type: "normal", label: "演示会议草稿（合成）", action: "demo" },
    { type: "normal", label: "退出 Arc", action: "quit" },
  ]);
}

if (!tray.ptr || !GlobalShortcut.register(key, () => show(true))) {
  void quit();
} else {
  dock = createDock(session, () => show(false), menu);
  if (!dockEnabled) {
    dock.show(false);
  }
  if (preferences.switches[snip.id] !== false) {
    tools.enable(snip);
  }
  menu();
  tray.on("tray-clicked", (event) => {
    const { action } = (event as { data: { action: string } }).data;
    switch (action) {
      case "settings":
        void updateSettings({ kind: "open" });
        break;
      case "reset-position":
        dock?.pin();
        if (panel && surface && !quick) {
          present(panel);
        }
        break;
      case "bubble":
        dock?.preview();
        break;
      case "resume":
        dock?.resume();
        break;
      case "deepseek":
        void setupDeepSeek();
        break;
      case "open":
        show(false);
        break;
      case "dock":
        void updateSettings({ kind: "toggle", id: "dock", enabled: !dockEnabled });
        break;
      case "capture":
        void updateSettings({
          kind: "toggle",
          id: snip.id,
          enabled: !tools.enabled(snip.id),
        });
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
