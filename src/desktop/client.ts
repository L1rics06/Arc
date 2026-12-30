import type { SessionView } from "../chat/contracts";
import type { ToolView } from "../contracts";
import { send } from "./bridge";
import { draggable } from "./drag";
import { renderMarkdown } from "./markdown";
import { showModelIcon } from "./model-icon";
import { createMotion, type Surface } from "./motion";
import type { SettingsView } from "./settings";

declare global {
  interface Window {
    __electrobunEventBridge: { postMessage(message: string): void };
    __electrobunWebviewId: number;
    arcUpdate(
      view: Omit<SessionView, "history"> & Partial<Pick<SessionView, "history">>,
      imageChanged: boolean,
    ): void;
    arcNotice(text: string): void;
    arcMode(surface: Surface, reset: boolean): void;
    arcHide(revision: number): void;
    arcReady(): void;
    arcTools(tools: ToolView[]): void;
    arcSettings(view: SettingsView, open: boolean): void;
    arcShortcut(keys: string[]): void;
  }
}

const element = (id: string) => document.getElementById(id)!;
const input = element("input") as HTMLTextAreaElement;
const recent = element("conversations") as HTMLDialogElement;
const searchDialog = element("searchAsk") as HTMLDialogElement;
const searchQuery = element("searchQuery") as HTMLTextAreaElement;
const attachments = element("attachments");
const add = element("add") as HTMLButtonElement;
const tools = element("tools");
let conversation: number | undefined;
let searchId: number | undefined;
let list: SessionView["conversations"];
let currentTarget = "";
const dialog = element("confirm") as HTMLDialogElement;
const reviewFrame = element("reviewFrame");
const zoom = element("zoom");
const askDialog = element("screenAsk") as HTMLDialogElement;
const thread = element("thread");
const scope = element("scope") as HTMLButtonElement;
draggable(document.querySelector("header")!);
let image: string | undefined;
let sequence = -1;
let pending: number | undefined;
let askId: number | undefined;
let running: number | undefined;
let wasRunning = false;

function setImage(id: string, data?: string) {
  const img = element(id) as HTMLImageElement;
  img.hidden = !data;
  if (data) {
    img.src = data;
  } else {
    img.removeAttribute("src");
  }
}

/** 原尺寸检查复用已获准的附件。放大期间隐藏发送操作，返回时重新核对发送范围。 */
function inspectImage(expanded: boolean) {
  dialog.classList.toggle("inspecting", expanded);
  zoom.setAttribute("aria-pressed", String(expanded));
  reviewFrame.scrollTo(0, 0);
  dialog.scrollTop = 0;
}

function toggleInspection() {
  const expanded = !dialog.classList.contains("inspecting");
  inspectImage(expanded);
  (expanded ? reviewFrame : zoom).focus();
}

zoom.onclick = toggleInspection;
element("reviewImage").onclick = toggleInspection;

/** 直接从数据 URL 头部读取 PNG 宽高，只为展示尺寸，不做整图解码。 */
function pngSize(data?: string) {
  if (!data) {
    return;
  }
  const comma = data.indexOf(",");
  let head: string;
  try {
    head = atob(data.slice(comma + 1, comma + 33));
  } catch {
    return undefined;
  }
  if (head.length < 24 || head.slice(12, 16) !== "IHDR") {
    return undefined;
  }
  const bytes = new DataView(Uint8Array.from(head, (unit) => unit.charCodeAt(0)).buffer);
  return bytes.getUint32(16) + " × " + bytes.getUint32(20);
}

// 附件上限与宿主一致：1200 万像素、4 MiB。数据地址里每 4 个字符对应 3 个字节。
const maxImage = 4 * 1024 * 1024;
const maxPixels = 12_000_000;
const dataHead = "data:image/png;base64,";

/** 用画布重新编码为 PNG。尺寸或体积超限时逐级等比缩小，仍放不下就放弃。 */
async function encodePng(data: string): Promise<string | undefined> {
  const image = new Image();
  image.src = data;
  try {
    await image.decode();
  } catch {
    return undefined;
  }
  const total = image.naturalWidth * image.naturalHeight;
  if (!total) {
    return undefined;
  }

  let scale = Math.min(1, Math.sqrt(maxPixels / total));
  for (;;) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.floor(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) {
      return undefined;
    }
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = canvas.toDataURL("image/png");
    if (png.length <= dataHead.length + Math.ceil(maxImage / 3) * 4) {
      return png;
    }
    if (scale < 0.05) {
      return undefined;
    }
    scale *= 0.85;
  }
}

/** 读取剪贴板里的图片。PNG 直接读文件头核对尺寸，其余格式或超限的图片重新编码。 */
async function readPasted(file: Blob): Promise<string | undefined> {
  const data = await new Promise<string | undefined>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : undefined);
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(file);
  });
  if (!data) {
    return undefined;
  }

  const head = new DataView(await file.slice(16, 24).arrayBuffer());
  if (file.type === "image/png" && file.size <= maxImage && head.byteLength === 8) {
    const pixels = head.getUint32(0) * head.getUint32(4);
    if (pixels > 0 && pixels <= maxPixels) {
      return data;
    }
  }
  return encodePng(data);
}

const rendered = new WeakMap<HTMLElement, { text: string; complete: boolean }>();

/** 保留已显示的节点，避免每个流式片段都抢走滚动位置和文本选区。 */
function renderMessages(view: SessionView) {
  const follow = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 50;
  const lines = [...view.history];
  if (view.running) {
    lines.push({ role: "user", text: view.running.question });
    lines.push({ role: "assistant", text: view.running.answer || "…" });
  }

  element("empty").hidden = lines.length > 0;
  const nodes = thread.querySelectorAll("article");
  lines.forEach((line, i) => {
    if (nodes[i] && wasRunning && view.running && i < view.history.length) {
      return;
    }
    const node = nodes[i] ?? document.createElement("article");
    node.className = line.role;
    const last = rendered.get(node);
    const complete = i < view.history.length;
    if (last?.text !== line.text || last.complete !== complete) {
      const origin = conversation;
      const content = renderMarkdown(line.text, (url) => send("link", { message: i, url }, origin));
      node.replaceChildren(content);
      rendered.set(node, { text: line.text, complete });
      line.sources?.forEach((source, index) => {
        const button = document.createElement("button");
        button.className = "source";
        button.title = source.url;
        button.textContent = "[" + (index + 1) + "] " + source.title;
        const host = document.createElement("small");
        host.textContent = new URL(source.url).hostname;
        button.append(host);
        button.onclick = () => send("source", { message: i, index }, conversation);
        node.append(button);
      });
    }
    if (!nodes[i]) {
      thread.append(node);
    }
  });
  for (const node of Array.from(nodes).slice(lines.length)) {
    node.remove();
  }
  if (follow || !wasRunning) {
    thread.scrollTop = thread.scrollHeight;
  }
}

// 流式片段每帧合并更新，终态到达或切换对话时废止上一帧。
let renderFrame = 0;
let historyCache: SessionView["history"] = [];
window.arcUpdate = (next, imageChanged) => {
  if (next.sequence <= sequence) {
    return;
  }
  historyCache = next.history ?? (conversation === next.conversation ? historyCache : []);
  const view: SessionView = { ...next, history: historyCache };
  const first = sequence < 0 || conversation !== view.conversation;
  if (first) {
    thread.querySelectorAll("article").forEach((node) => node.remove());
    recent.close();
  }
  conversation = view.conversation;
  currentTarget = view.target;
  list = view.conversations;
  if (recent.open && !view.running) {
    renderConversations();
  }
  add.disabled = !!(view.running || view.searchRequest || view.screenRequest || view.preview);
  if (first || add.disabled) {
    showTools(false);
  }
  if (searchId !== view.searchRequest?.id) {
    searchId = view.searchRequest?.id;
    if (view.searchRequest) {
      element("searchNotice").textContent =
        "仅把下方检索词发给 " +
        view.searchProvider +
        "。摘要会随问题和对话前文发给 " +
        view.target +
        "。";
      searchQuery.value = view.searchRequest.query;
      searchDialog.showModal();
      searchQuery.focus();
    } else {
      searchDialog.close();
      searchQuery.value = "";
      input.focus();
    }
  }
  sequence = view.sequence;
  running = view.running?.id;
  const busy = !!view.running;
  element("echoLabel").textContent = busy
    ? "回答中"
    : view.status === "回答完成"
      ? "已回答"
      : "Arc";

  cancelAnimationFrame(renderFrame);
  if (wasRunning && busy && !first) {
    renderFrame = requestAnimationFrame(() => renderMessages(view));
  } else {
    renderMessages(view);
  }
  if (first || busy || wasRunning) {
    input.value = view.draft;
  }
  input.readOnly = busy;
  element("send").hidden = busy;
  element("stop").hidden = !busy;
  document.body.classList.toggle("busy", busy);
  // 只有发送确认需要展示完整目的地，常驻标题和悬停提示不带服务地址。
  const model = view.target.split(" · ", 1)[0]!;
  element("target").textContent = model;
  showModelIcon(model);
  element("status").textContent = view.status;
  element("storage").textContent = view.storageIssue ?? "";

  if (imageChanged) {
    image = view.image;
    setImage("preview", image);
    element("attachment").hidden = !image;
    input.placeholder = image ? "问问这张图，或直接回车让 Arc 解释…" : "问问 Arc…";
  }
  scope.disabled = busy;
  if (pending !== view.preview?.id || imageChanged) {
    inspectImage(false);
    zoom.hidden = !view.preview || !image;
    reviewFrame.hidden = zoom.hidden;
  }
  pending = view.preview?.id;
  if (view.preview) {
    // 看屏截图复用同一个确认对话框，只替换标题、说明和尺寸行。
    const pendingScreen = !!view.preview.screen;
    element("scopeTitle").hidden = pendingScreen;
    element("screenTitle").hidden = !pendingScreen;
    element("scopeHint").hidden = pendingScreen;
    element("screenHint").hidden = !pendingScreen;
    const meta = element("screenMeta");
    meta.hidden = !pendingScreen;
    if (pendingScreen) {
      meta.textContent = "PNG · " + (pngSize(image) ?? "未知尺寸");
    }
    (element("allow") as HTMLButtonElement).disabled = pendingScreen && !image;
    const rows = view.preview.messages.map((m) => (m.role === "user" ? "我　" : "Arc　") + m.text);
    element("details").textContent = [
      view.target,
      ...rows,
      "系统提示词\n" + view.preview.system,
    ].join("\n\n");
    setImage("reviewImage", image);
    if (!dialog.open) {
      dialog.showModal();
    }
    element("details").scrollTop = 0;
    element("back").focus();
  } else if (dialog.open) {
    dialog.close();
    setImage("reviewImage");
    element("details").textContent = "";
    input.focus();
  }

  // 截屏授权由独立对话框确认，宿主发布新快照后按请求标识开关，Esc 走取消。
  const ask = view.screenRequest;
  if (ask?.id !== askId) {
    askId = ask?.id;
    if (ask) {
      askDialog.showModal();
      // 按住回车提交问题时，键盘重复事件不能顺势同意截屏。
      element("screenCancel").focus();
    } else if (askDialog.open) {
      askDialog.close();
      if (!dialog.open && !searchDialog.open && !recent.open) {
        input.focus();
      }
    }
  }

  if (
    wasRunning &&
    !busy &&
    !dialog.open &&
    !askDialog.open &&
    !searchDialog.open &&
    !recent.open
  ) {
    input.focus();
  }
  wasRunning = busy;
};
window.arcNotice = (text) => {
  element("status").textContent = text;
};

/** 在原操作行展开附件选项，紧凑快捷框无需增高，也不会挡住草稿。 */
function showTools(open: boolean) {
  if (tools.hidden === !open) {
    return;
  }
  tools.hidden = !open;
  add.setAttribute("aria-expanded", String(open));
  add.title = open ? "收起附件选项" : "添加附件";
}

add.onclick = () => {
  showTools(tools.hidden);
  if (!tools.hidden) {
    tools.querySelector("button")?.focus({ preventScroll: true });
  }
};
function dismissTools(event: Event) {
  if (!attachments.contains(event.target as Node)) {
    showTools(false);
  }
}
document.addEventListener("pointerdown", dismissTools);
document.addEventListener("focusin", dismissTools);
window.addEventListener("blur", () => showTools(false));

/** 只展示宿主挂载的手动附件插件。撤下最后一项时一并收起加号。 */
window.arcTools = (items) => {
  const template = element("toolButton") as HTMLTemplateElement;
  const focused = attachments.contains(document.activeElement);
  showTools(false);
  attachments.hidden = !items.length;
  tools.replaceChildren();
  for (const tool of items) {
    const button = template.content.firstElementChild!.cloneNode(true) as HTMLButtonElement;
    button.querySelector("span")!.textContent = tool.label;
    button.onclick = () => {
      if (tools.hidden || add.disabled || !button.isConnected) {
        return;
      }
      showTools(false);
      input.focus();
      send("tool", tool.id, conversation);
    };
    tools.append(button);
  }
  if (focused) {
    input.focus();
  }
};

/** 宿主回传当前的唤起快捷键，空状态里的提示随之更新。 */
window.arcShortcut = (keys) => {
  const parts: Node[] = [];
  keys.forEach((key, index) => {
    if (index) {
      parts.push(document.createTextNode(" + "));
    }
    const kbd = document.createElement("kbd");
    kbd.textContent = key;
    parts.push(kbd);
  });
  element("hotkey-hint").replaceChildren(...parts, document.createTextNode(" 在鼠标旁唤起"));
};

const motion = createMotion(send);
window.arcHide = (revision) => {
  showTools(false);
  recent.close();
  motion.hide(revision);
};
window.arcReady = () => {
  // 隐藏窗口可能暂停动画帧，字体完成后直接通知宿主，不依赖首帧回调。
  void document.fonts.ready.then(() => send("ready"));
};

/** 两个入口共用一个输入框。切换时沿用已有草稿和选区。 */
window.arcMode = (surface, reset) => {
  document.body.classList.toggle("quick", surface.quick);
  showTools(false);
  motion.show(surface, reset);
  if (!dialog.open && !askDialog.open && !searchDialog.open && !recent.open) {
    input.focus();
  }
  requestAnimationFrame(() => {
    thread.scrollTop = thread.scrollHeight;
  });
};

function collapse() {
  send("dismiss");
}
window.addEventListener("keydown", (event) => {
  // 长按回车展开附件时，重复的按键不能顺势启动截图。
  if (
    (!tools.hidden || dialog.open || askDialog.open || searchDialog.open) &&
    event.key === "Enter" &&
    event.repeat
  ) {
    event.preventDefault();
    return;
  }
  // 焦点停在按钮上时粘贴事件到不了编辑器。空闲状态下先把焦点送回输入框，随后的默认粘贴落在它上面。
  if (
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === "v" &&
    !dialog.open &&
    !askDialog.open &&
    !searchDialog.open &&
    !recent.open &&
    document.activeElement !== input
  ) {
    input.focus({ preventScroll: true });
  }
  // Esc 在模态对话框里交给各自的 oncancel，只有空闲时才收起面板。
  if (
    event.key === "Escape" &&
    !event.isComposing &&
    !dialog.open &&
    !askDialog.open &&
    !searchDialog.open &&
    !recent.open
  ) {
    event.preventDefault();
    if (!tools.hidden) {
      showTools(false);
      input.focus();
      return;
    }
    collapse();
  }
});

input.oninput = () => send("draft", input.value, conversation);
/** 输入框里的粘贴只拦截图片：交给宿主校验后作为本轮附件。文字和其他内容仍走浏览器的默认粘贴。 */
input.onpaste = (event) => {
  const item = Array.from(event.clipboardData?.items ?? []).find(
    (entry) => entry.kind === "file" && entry.type.startsWith("image/"),
  );
  const file = item?.getAsFile();
  if (!file || running) {
    return;
  }
  event.preventDefault();
  element("status").textContent = "正在读取图片…";
  const origin = conversation;
  const version = sequence;
  void readPasted(file).then((data) => {
    if (origin !== conversation || version !== sequence) {
      return;
    }
    if (data) {
      send("paste", data, origin);
    } else {
      element("status").textContent = "无法使用剪贴板里的这张图片。";
    }
  });
};
// 禁止拖入文件或网址触发页面导航。图片只能经宿主选区或粘贴进入本轮。
window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", (event) => event.preventDefault());

/** 编辑器只能提交当前显示的回合，窗口外的选区和前文由宿主补齐。 */
function submit(action: "submit" | "review") {
  if (!running && !pending && !askId && !searchId && sequence >= 0) {
    send(action, { text: input.value, sequence });
  }
}

input.onkeydown = (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    if (!event.repeat) {
      submit("submit");
    }
  }
};

element("send").onclick = () => submit("submit");
scope.onclick = () => submit("review");
element("expand").onclick = () => send("expand");
element("collapse").onclick = collapse;
element("remove").onclick = () => send("remove", undefined, conversation);
element("stop").onclick = () => send("stop", running);
element("reset").onclick = () => {
  send("reset", undefined, conversation);
  input.focus();
};
/** 历史标题来自宿主。切回其他服务前先让用户选回原模型，页面不能搬运消息。 */
function renderConversations() {
  const container = element("conversationList");
  container.replaceChildren();
  if (!list?.length) {
    container.textContent = "暂无其他对话";
    return;
  }
  for (const item of list) {
    const row = document.createElement("div");
    const resume = document.createElement("button");
    resume.disabled = !!item.unavailable || item.target !== currentTarget;
    resume.textContent =
      (resume.disabled ? "请先切回 " + item.target.split(" · ")[0] + " · " : "") + item.title;
    resume.title = resume.textContent;
    resume.onclick = () => send("switch", item.id, conversation);
    const remove = document.createElement("button");
    remove.textContent = "删除";
    remove.onclick = () => {
      remove.textContent = "确认删除";
      remove.onclick = () => send("delete", item.id, conversation);
    };
    row.append(resume, remove);
    container.append(row);
  }
}

element("settings").onclick = () => send("settings", { kind: "open" });
element("recent").onclick = () => {
  renderConversations();
  send("browse", true);
  recent.showModal();
};
recent.onclose = () => send("browse", false);
element("close-list").onclick = () => recent.close();
element("searchAllow").onclick = () =>
  send("searchDecide", { id: searchId, query: searchQuery.value });
element("searchCancel").onclick = () => send("searchDecide", { id: searchId });
searchDialog.oncancel = (event) => {
  event.preventDefault();
  send("searchDecide", { id: searchId });
};

/** 由宿主在核对预览编号后释放整屏图，避免无编号的移除误删下一张附件。 */
function cancelPreview() {
  send("reject", pending);
}

/** 看屏授权只回传请求标识和布尔值，实际截屏由宿主在允许后执行。 */
function decideScreen(allow: boolean) {
  if (askId !== undefined) {
    send("screenDecide", { id: askId, allow });
  }
}

element("back").onclick = cancelPreview;
element("allow").onclick = () => send("confirm", pending);
dialog.oncancel = (event) => {
  event.preventDefault();
  if (dialog.classList.contains("inspecting")) {
    toggleInspection();
    return;
  }
  cancelPreview();
};
element("screenAllow").onclick = () => decideScreen(true);
element("screenCancel").onclick = () => decideScreen(false);
askDialog.oncancel = (event) => {
  event.preventDefault();
  decideScreen(false);
};
