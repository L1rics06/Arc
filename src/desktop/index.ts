import "./dpi";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ChatError } from "../chat/contracts";
import { defaults, readHarness } from "../chat/harness";
import { readPersona } from "../chat/persona";
import { createSession } from "../chat/session";
import { openConversations } from "../data/conversations";
import { classic, reading as paper } from "../plugins/display";
import { research } from "../plugins/research";
import { screenOnce } from "../plugins/screen-once";
import { screenshot } from "../plugins/screenshot";
import { readApi, sameApiService } from "../providers/api";
import { connect } from "../providers/model";
import { pastedAttachment } from "../runtime/png";
import { createScreenRuntime } from "../runtime/screen";
import { capture, capturePrimary } from "./capture";
import {
  configureApiKey,
  configureDeepSeek,
  forgetApiKey,
  savedApiKey,
  savedDeepSeekKey,
} from "./credentials";
import { createDisplay } from "./display";
import { createDock } from "./dock";
import { focusView } from "./focus";
import { windowFonts } from "./fonts";
import { BrowserWindow, events, GlobalShortcut, Screen, Tray, Utils } from "./host";
import { aroundPill, contour, fitQuick, type Point, place } from "./layout";
import { displayAt, windowDrag } from "./move";
import { createObservationController } from "./observation-controller";
import { asciiScript, panelActions, panelHtml, panelLabels, renderer } from "./panel";
import { pluginSettings } from "./plugin-settings";
import {
  type ModelId,
  modelCatalog,
  modelOptions,
  preferenceStore,
  type SettingsView,
  switches,
} from "./settings";
import { createSettingsWindow } from "./settings-window";
import { roundWindow } from "./shape";
import { desktopShortcuts, shortcutKeys } from "./shortcut";
import { hideFromTaskbar } from "./taskbar";
import { createTools } from "./tools";

const tray = new Tray({ title: "Arc" });
const store = preferenceStore();
const preferences = store.read();
const display = createDisplay([classic, paper], preferences.display);
let recordingShortcut = false;
const shortcuts = desktopShortcuts(
  GlobalShortcut,
  () => {
    if (!recordingShortcut) {
      show(true);
    }
  },
  () => {
    if (!recordingShortcut) {
      void selectArea(snip.id, true);
    }
  },
  preferences,
);
const keys = shortcuts.keys;
let savedKey = process.env.DEEPSEEK_API_KEY === undefined ? savedDeepSeekKey() : undefined;

/** 每次发现预设凭据时也保留本机配置的独立 API。 */
function loadCatalog() {
  return modelCatalog(
    process.env,
    savedKey,
    preferences.model,
    undefined,
    preferences.api,
    savedApiKey(preferences.api),
  );
}

let catalog = loadCatalog();
let selected = catalog.initial;
const session = createSession(
  selected && catalog.models.get(selected),
  Date.now,
  () => preferences.persona,
  { settings: () => preferences.harness ?? defaults },
  research(process.env.TAVILY_API_KEY),
  openConversations,
);
session.setBackground(preferences.switches.background ?? true);
let settingsPage: string | undefined;
let settingsNotice = "";
const settingsWindow = createSettingsWindow(
  display,
  (command) => {
    if (!selection && !exiting) {
      void updateSettings(command);
    }
  },
  () => {
    settingsPage = "general";
    syncSettings(true);
  },
  () => {
    leaveObservationPage();
    recordingShortcut = false;
    settingsPage = undefined;
  },
);

let panel: BrowserWindow | undefined;
let selection: AbortController | undefined;
let demoRunning = false;
let exiting = false;

let dock: ReturnType<typeof createDock> | undefined;
let dockEnabled = preferences.switches.dock ?? true;
let quick = false;
let reading = false;
let browsing = false;
let ready = false;
let pendingOpen = false;
let cursor: Point | undefined;
let surface: ReturnType<typeof layout> | undefined;
let closing: "close" | "switch" | undefined;
let targetHeight = 0;
let revision = 0;
let settle: ReturnType<typeof setTimeout> | undefined;
const snip = screenshot(capture);
const screenTool = screenOnce((signal) => withHiddenPanel(signal, capturePrimary));
const screenRuntime = createScreenRuntime(session.setScreen);
let observing = false;
const observation = createObservationController(
  () => {
    if (exiting) {
      return;
    }

    // 只有启停才需重建托盘菜单。采样中的状态变化不触发聊天、弹窗或桌宠提示。
    const active = observation.active();
    if (observing !== active) {
      observing = active;
      menu();
      if (settingsPage === "plugins") {
        syncSettings();
      }
    }
    if (settingsPage === "observation") {
      syncSettings();
    }
  },
  {
    // 采图时遮住 Arc 自己的窗口：对话内容不进入分析，也不必为采图闪动面板或胶囊。
    cover: () => [panel?.ptr ?? 0, dock?.handle() ?? 0, settingsWindow.handle()],
  },
);
const tools = createTools((list) => {
  shortcuts.setCapture(!exiting && list.some((item) => item.id === snip.id));
  if (panel && ready && !exiting) {
    panel.webview.executeJavascript("window.arcTools(" + asciiScript(JSON.stringify(list)) + ")");
  }
  if (!exiting) {
    syncSettings();
    menu();
  }
});

const plugins = pluginSettings(tools, snip, screenRuntime, screenTool, observation, display);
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
  ...plugins.entries,
]);

// 设置只订阅模型切换所需的状态。流式片段不刷新设置，也不把聊天内容发到第二个窗口。
let settingsSequence = -1;
session.observe((view) => {
  const sequence = view.running ? -1 : view.sequence;
  if (settingsSequence !== sequence) {
    settingsSequence = sequence;
    syncSettings();
  }
});

/** 只发送脱敏视图。插件卸载后保留开关，方便用户随时恢复。 */
function syncSettings(open = false) {
  if (!settingsPage || exiting) {
    return;
  }
  const chat = session.snapshot();
  const view: SettingsView = {
    display: display.id(),
    displays: display.list(),
    chat: {
      sequence: chat.sequence,
      busy: !!(chat.running || chat.screenRequest || chat.preview || chat.searchRequest),
      history: !!chat.history.length,
    },
    searchProvider: chat.searchProvider ?? "",
    harness: preferences.harness ?? defaults,
    switches: options.list(),
    models: modelOptions(catalog.models, selected),
    managedKey: process.env.DEEPSEEK_API_KEY !== undefined,
    notice: settingsNotice,
    shortcut: shortcutKeys(keys.shortcut).join(" + "),
    captureShortcut: shortcutKeys(keys.captureShortcut).join(" + "),
    shortcutActive: shortcuts.active("shortcut"),
    captureActive: shortcuts.active("captureShortcut"),
    api: preferences.api,
    apiReady: catalog.models.has("api"),
    explicitApi: catalog.explicit,
    traits: preferences.persona?.traits,
  };

  // 历史摘要只进入正在查看的记忆页。其他页面只取状态，不读取本机记录。
  if (!selection) {
    const onMemory = settingsPage === "observation";
    const current = observation.snapshot(onMemory);
    view.observation = onMemory ? current : { ...current, items: [] };
  }
  settingsWindow.update(view, open);
}

function saveSettings() {
  settingsNotice = store.save(
    preferences.model,
    options.list(),
    preferences.persona,
    keys.shortcut,
    preferences.harness,
    preferences.display,
    keys.captureShortcut,
    preferences.api,
  )
    ? ""
    : "暂时无法保存，更改仅在本次运行有效。";
  syncSettings();
}

/** 离开记忆页就让旧页面手里的修订失效，迟到的开始或删除按钮不能继续生效。 */
function leaveObservationPage() {
  if (settingsPage === "observation") {
    observation.invalidateView();
  }
}

/** 设置页与托盘共用同一入口。切换前复核会话版本，避免迟到的回调清空新一轮问答。 */
async function updateSettings(command: unknown) {
  if (!command || typeof command !== "object" || exiting) {
    return;
  }
  const { kind, id, enabled, sequence, clear, accelerator } = command as Record<string, unknown>;
  if (kind === "open") {
    if (!selection) {
      settingsWindow.open();
    }
    return;
  }
  if (kind === "display" && settingsPage === "appearance") {
    if (await display.select(id)) {
      preferences.display = display.id();
      saveSettings();
    }
    return;
  }
  if (kind === "harness" && settingsPage === "harness") {
    const { field, value } = command as Record<string, unknown>;
    if (typeof field !== "string" || !(field === "reset" || Object.hasOwn(defaults, field))) {
      return;
    }
    const next =
      field === "reset"
        ? defaults
        : readHarness({ ...(preferences.harness ?? defaults), [field]: value });
    if (next) {
      preferences.harness = next;
      saveSettings();
    }
    return;
  }
  if (kind === "page" && settingsPage && typeof id === "string" && id !== settingsPage) {
    if (
      [
        "general",
        "appearance",
        "models",
        "api",
        "plugins",
        "observation",
        "about",
        "persona",
        "harness",
      ].includes(id)
    ) {
      leaveObservationPage();
      recordingShortcut = false;
      settingsPage = id;
      syncSettings();
    }
    return;
  }
  if (kind === "observation") {
    if (settingsPage === "observation" && !selection) {
      observation.command(command);
    }
    return;
  }
  if (kind === "persona") {
    const { traits } = command as Record<string, unknown>;
    if (
      settingsPage !== "persona" ||
      selection ||
      typeof traits !== "string" ||
      traits.length > 240
    ) {
      return;
    }

    const persona = readPersona(traits);
    if (persona) {
      preferences.persona = persona;
    } else {
      delete preferences.persona;
    }
    saveSettings();
    return;
  }
  if (kind === "record" && settingsPage === "general") {
    // 已注册的组合键会被 Windows 先于 WebView 截获，录制期间不要意外打开选区。
    recordingShortcut = enabled === true;
    return;
  }
  if (kind === "shortcut" && settingsPage === "general") {
    if (id !== "shortcut" && id !== "captureShortcut") {
      return;
    }
    if (shortcuts.change(id, accelerator)) {
      panel?.webview.executeJavascript(
        "window.arcShortcut(" + JSON.stringify(shortcutKeys(keys.shortcut)) + ")",
      );
      saveSettings();
      menu();
    } else {
      settingsNotice = "该组合键无效或已占用。请为两个入口分别选择不同的快捷键。";
      syncSettings();
    }
    return;
  }
  if (kind === "api" && settingsPage === "api") {
    updateApi(command as Record<string, unknown>);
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
      view.screenRequest ||
      sequence !== view.sequence ||
      !session.useModel(target, clear === true)
    ) {
      settingsNotice = "会话状态已改变，请重新选择模型。";
      syncSettings();
      return;
    }
    selected = id as ModelId;
    observation.use(target);
    preferences.model = selected;
    saveSettings();
  }
}

/** 只接受独立设置页的显式操作。更新当前连接也要重新核对对话和观察授权。 */
function updateApi(command: Record<string, unknown>) {
  const view = session.snapshot();
  const old = preferences.api;
  const remove = command.op === "remove";
  const switching = !remove || selected === "api";
  if (
    selection ||
    view.sequence !== command.sequence ||
    view.running ||
    view.preview ||
    view.searchRequest ||
    view.screenRequest ||
    (switching && view.history.length && command.clear !== true)
  ) {
    settingsNotice = "对话状态已变化，请结束当前请求后重试。";
    syncSettings();
    return;
  }

  const api = readApi(command.profile);
  if (remove ? !old || command.clear !== true : command.op !== "save" || !api) {
    settingsNotice = "请核对 API 地址、协议和模型 ID。只有本机服务可以使用 HTTP 或免密。";
    syncSettings();
    return;
  }

  try {
    if (remove) {
      if (switching) {
        if (!session.useModel(undefined, !!view.history.length)) {
          throw new Error("无法断开当前模型");
        }
        // 保留已选标识，防止下次启动误投到其他服务。
        selected = undefined;
        observation.use(undefined);
      }
      catalog.models.delete("api");
      delete preferences.api;
    } else if (api) {
      let token = sameApiService(old, api) ? savedApiKey(api) : undefined;
      if (api.auth !== "none" && (!token || command.replace === true)) {
        if (!configureApiKey(api)) {
          settingsNotice = "已取消，原连接保持不变。";
          syncSettings();
          return;
        }
        token = savedApiKey(api);
      }
      const model = connect({ ...api, token: token ?? "" });
      if (!session.useModel(model, !!view.history.length)) {
        throw new Error("模型切换失败");
      }
      catalog.models.set("api", model);
      preferences.api = api;
      preferences.model = selected = "api";
      observation.use(model);
    }
    saveSettings();
    // 配置文件写入失败时仍需保留旧地址的凭据，避免破坏下次启动。
    if (!settingsNotice) {
      settingsNotice = remove ? "已移除自定义 API。" : "已保存并启用，尚未发送请求。";
      if (
        old &&
        (remove || (api && !sameApiService(old, api))) &&
        savedApiKey(old) &&
        !forgetApiKey(old)
      ) {
        settingsNotice += " 旧密钥未能删除，请检查 Windows 凭据管理器。";
      }
    }
  } catch {
    settingsNotice = "未能配置 API，请检查密钥格式和 Windows 凭据管理器。";
  }
  syncSettings();
}

/** 退出时先取消截图与模型请求，等待工具回收完毕。 */
async function quit() {
  if (exiting) {
    return;
  }

  exiting = true;
  clearTimeout(settle);
  selection?.abort();
  session.close();
  shortcuts.release();
  tray.remove();
  await Promise.allSettled([
    observation.close(),
    tools.close(),
    screenRuntime.close(),
    display.close(),
  ]);
  Utils.quit();
}

/** 先让页面选中输入框，再将原生键盘焦点交给 WebView。 */
function showAndFocus(win: BrowserWindow) {
  if (exiting || win !== panel) {
    return;
  }

  win.webview.executeJavascript(
    'if (!document.querySelector("dialog[open]")) { document.getElementById("input")?.focus(); }',
  );
  if (surface?.quick && session.snapshot().image) {
    // Electrobun 的 show 会先把焦点设到外层窗口，截图后直接激活编辑器。
    win.showInactive();
    if (focusView(win.ptr, true)) {
      return;
    }
  }

  win.show();
  focusView(win.ptr);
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
  const full =
    !quick || reading || browsing || !!view.preview || !!view.screenRequest || !!view.searchRequest;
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
    capture: reset && quick && !!session.snapshot().image,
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
  browsing = false;
  clearTimeout(settle);
  win.webview.executeJavascript("window.arcHide(" + ++revision + ")");
}

/** 两种截图共用一个窗口借用。原生窗口关闭时中止当前任务，旧回调不能唤回已销毁的窗口。 */
async function withHiddenPanel<T>(
  signal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T | undefined>,
  accept?: (image: T) => void,
  direct = false,
) {
  const win = panel;
  if (
    !win ||
    selection ||
    closing ||
    exiting ||
    signal?.aborted ||
    (!direct && (!ready || !surface))
  ) {
    return;
  }

  const job = new AbortController();
  const life = signal ? AbortSignal.any([signal, job.signal]) : job.signal;
  let restore = !!surface || pendingOpen;
  selection = job;
  clearTimeout(settle);
  surface = undefined;
  revision++;
  try {
    win.hide();
    settingsWindow.conceal();
    dock?.show(false);
    const image = await run(life);
    if (image && win === panel && !life.aborted && !exiting) {
      // 回填发生在窗口隐藏期间，首次呈现就按带图高度展开，避免空框闪现。
      accept?.(image);
      restore = true;
      return image;
    }
  } catch (error) {
    if (!life.aborted && win === panel && !exiting) {
      throw error;
    }
  } finally {
    selection = undefined;
    if (!exiting) {
      settingsWindow.restore();
      syncSettings();
    }
    if (restore && win === panel && !exiting) {
      present(win);
    } else if (!exiting) {
      dock?.show(dockEnabled);
    }
  }
}

/** 手动选区只填入编辑器，不能完成单次看屏的确认。 */
async function selectArea(id: string, direct = false) {
  const view = session.snapshot();
  if (
    selection ||
    closing ||
    exiting ||
    browsing ||
    view.searchRequest ||
    view.screenRequest ||
    view.preview ||
    view.running ||
    !tools.list().some((tool) => tool.id === id)
  ) {
    return;
  }

  // 首次使用时让隐藏的编辑器和原生选区并行加载。取消时不弹出新面板。
  if (direct && !panel) {
    quick = true;
    cursor = Screen.getCursorScreenPoint();
    createPanel();
  }
  const win = panel;
  try {
    await withHiddenPanel(
      undefined,
      (signal) => tools.run(id, signal),
      (image) => {
        if (direct) {
          quick = true;
          reading = false;
          cursor = Screen.getCursorScreenPoint();
        }
        session.attach(image);
      },
      direct,
    );
  } catch (error) {
    if (win && win === panel && !exiting) {
      const text = error instanceof ChatError ? error.message : "截图已停止，请重试。";
      if (surface) {
        win.webview.executeJavascript(
          "window.arcNotice(" + asciiScript(JSON.stringify(text)) + ")",
        );
      } else {
        await Utils.showMessageBox({ title: "Arc · 截图", message: text });
      }
    }
  }
}

/** 粘贴的图片与手动选区走同一条附件路径，同样不能完成单次看屏的确认。 */
function pasteImage(win: BrowserWindow, data: unknown) {
  const view = session.snapshot();
  if (win !== panel || view.searchRequest || view.screenRequest || view.preview || view.running) {
    return;
  }
  try {
    session.attach(pastedAttachment(data));
  } catch (error) {
    const text = error instanceof ChatError ? error.message : "粘贴失败，请重试。";
    win.webview.executeJavascript("window.arcNotice(" + asciiScript(JSON.stringify(text)) + ")");
  }
}

/** 隐藏时就设置目标区域。胶囊到面板的过渡由页面透明裁剪完成。 */
function present(win: BrowserWindow) {
  if (win !== panel || exiting || selection) {
    return;
  }
  pendingOpen = !ready;
  if (pendingOpen) {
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

  // 胶囊只恢复置顶，键盘焦点始终交给编辑器。
  dock?.show(dockEnabled && quick);
  if (reset) {
    clip(win, next, dimensions(next).height);
  }

  showAndFocus(win);

  // Windows 显示窗口时可能重置区域，随后由 resize 写入完整的目标范围。
  targetHeight = 0;
  resize(win, reset);
}

function sameFrame(a: BrowserWindow["frame"], b: BrowserWindow["frame"]) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** 只接收当前窗口、当前动画的回调。切换入口时保留同一个编辑器和草稿。 */
function navigate(win: BrowserWindow, action: string, value: unknown) {
  if (action === "ready" && !ready) {
    ready = true;
    if (pendingOpen) {
      present(win);
    }
  } else if (action === "browse") {
    browsing = value === true;
    resize(win);
  } else if (action === "expand") {
    show(false);
  } else if (action === "dismiss") {
    dismiss(win, "close");
  } else if (action === "settled" && value === revision && surface && !closing) {
    clearTimeout(settle);
    clip(win, surface, targetHeight);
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
    !view.preview &&
    !view.screenRequest
  ) {
    const saved = savedDeepSeekKey();
    if (saved) {
      savedKey = saved;
      catalog = loadCatalog();
      const next = catalog.initial && catalog.models.get(catalog.initial);
      if (next && session.useModel(next)) {
        selected = catalog.initial;
        observation.use(next);
      }
    }
  }

  if (panel) {
    present(panel);
    return;
  }

  pendingOpen = true;
  createPanel();
}

/** 创建后保持隐藏，只有明确的唤起请求或截图完成才交付焦点。 */
function createPanel() {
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

  // 面板与胶囊都是浮动入口，不占任务栏按钮，展开和收起时任务栏保持不动。
  hideFromTaskbar(win.ptr);
  // 原生宿主在创建 WebView 期间仍可能短暂显示 HWND。尽早隐藏并设好首帧裁剪。
  win.hide();
  clip(win, initial, dimensions(initial).height);
  panel = win;

  const dom = "dom-ready-" + win.webview.id;
  const channel = "host-message-" + win.webview.id;
  const fonts = windowFonts((js) => win.webview.executeJavascript(js));
  const drag = windowDrag(win);
  const handle = panelActions(
    session,
    token,
    (id) => void selectArea(id),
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
      if (ready && surface && !closing && (command as { kind?: unknown } | null)?.kind === "open") {
        void updateSettings({ kind: "open" });
      }
    },
    (data) => pasteImage(win, data),
    (url) => Utils.openExternal(url),
  );
  const message = (event: { data: { detail: unknown } }) => {
    if (win !== panel || exiting || (ready && (!surface || selection))) {
      return;
    }
    // 尚未显示和即将收起时仅接纳对应的生命周期事件，迟到的确认不能启动截图或发送。
    const detail = event.data.detail;
    const action = (detail as { action?: unknown } | null)?.action;
    if ((!ready && action !== "ready") || (closing && action !== "collapse")) {
      return;
    }
    handle(detail);
  };

  let detach: (() => void) | undefined;
  let detachDisplay: (() => void) | undefined;
  const loaded = () => {
    if (win !== panel || exiting) {
      return;
    }
    detachDisplay?.();
    detachDisplay = display.attach("panel", (js) => win.webview.executeJavascript(js));
    fonts(
      panelLabels +
        "系统提示词请先切回原模型删除确认检索词仅把下方发给摘要会随问题和对话前文暂无其他论文搜索网页移除图片加载不支持的图片地址失败",
    );
    detach?.();
    const render = renderer((js) => win.webview.executeJavascript(js));
    win.webview.executeJavascript(
      "window.arcTools(" + asciiScript(JSON.stringify(tools.list())) + ")",
    );
    win.webview.executeJavascript(
      "window.arcShortcut(" + JSON.stringify(shortcutKeys(keys.shortcut)) + ")",
    );
    let previousAnswer = "";
    detach = session.observe((view) => {
      if (!exiting && win === panel) {
        const answer = view.running?.answer ?? "";
        if (previousAnswer && answer.startsWith(previousAnswer)) {
          // 流式追加时只查找新增字形，不重复扫描整段对话。
          fonts(answer.slice(previousAnswer.length));
        } else {
          fonts(view.target + view.draft + answer + (view.searchRequest?.query ?? ""));
          for (const item of view.conversations ?? []) {
            fonts(item.title + item.target);
          }
          for (const message of view.history) {
            fonts(message.text);
            for (const source of message.sources ?? []) {
              fonts(source.title);
            }
          }
        }
        previousAnswer = answer;
        fonts(view.status + (view.storageIssue ?? "") + (view.preview?.system ?? ""));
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
    detachDisplay?.();
    if (panel === win) {
      clearTimeout(settle);
      ready = false;
      pendingOpen = false;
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
  if (
    view.history.length ||
    view.running ||
    view.preview ||
    view.screenRequest ||
    view.searchRequest ||
    selection
  ) {
    await Utils.showMessageBox({
      title: "Arc · 设置 DeepSeek",
      message: "请先结束当前请求或预览。有历史记录时，请点加号开始新对话后再切换模型。",
    });
    return;
  }

  try {
    if (configureDeepSeek()) {
      savedKey = savedDeepSeekKey();
      catalog = loadCatalog();
      const model = catalog.models.get("deepseek-flash");
      if (!model || !session.useModel(model)) {
        throw new Error("凭据未生效");
      }
      preferences.model = selected = "deepseek-flash";
      observation.use(model);
      saveSettings();
      if (!surface && !settingsPage) {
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
    {
      type: "normal",
      label: observing ? "正在观察 · 停止后台观察" : "后台观察已关闭",
      action: "stop-observation",
      enabled: observing,
    },
    { type: "normal", label: "移回右下角", action: "reset-position" },
    { type: "normal", label: "设置 DeepSeek…", action: "deepseek" },
    {
      type: "normal",
      label: quiet ? "结束安静时段" : "预览主动搭话气泡",
      action: quiet ? "resume" : "bubble",
      enabled: quiet || !!dock?.canPreview(),
    },
    { type: "normal", label: dockEnabled ? "隐藏胶囊" : "显示胶囊", action: "dock" },
    {
      type: "normal",
      label:
        "截图提问" +
        (shortcuts.active("captureShortcut")
          ? "    " + shortcutKeys(keys.captureShortcut).join(" + ")
          : ""),
      action: "quick-capture",
      enabled: installed,
    },
    { type: "normal", label: installed ? "停用截图插件" : "启用截图插件", action: "capture" },
    { type: "normal", label: "演示会议草稿（合成）", action: "demo" },
    { type: "normal", label: "退出 Arc", action: "quit" },
  ]);
}

if (!tray.ptr) {
  void quit();
} else {
  shortcuts.start();
  observation.use(selected && catalog.models.get(selected));
  dock = createDock(session, () => show(false), menu, display);
  if (!dockEnabled) {
    dock.show(false);
  }
  plugins.restore(preferences.switches);
  menu();
  tray.on("tray-clicked", (event) => {
    const { action } = (event as { data: { action: string } }).data;
    switch (action) {
      case "stop-observation": {
        // 停止只需要状态和修订号，托盘无需取得任何记忆内容。
        const state = observation.snapshot(false);
        if (state.active) {
          observation.command({ kind: "observation", op: "stop", revision: state.revision });
        }
        break;
      }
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
      case "quick-capture":
        void selectArea(snip.id, true);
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
