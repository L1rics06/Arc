import type { SessionView } from "../chat/contracts";
import type { ToolView } from "../contracts";
import { send } from "./bridge";
import { draggable } from "./drag";
import { showModelIcon } from "./model-icon";
import { createMotion, type Surface } from "./motion";
import type { SettingsView } from "./settings";
import { createSettingsView } from "./settings-view";

declare global {
  interface Window {
    __electrobunEventBridge: { postMessage(message: string): void };
    __electrobunWebviewId: number;
    arcUpdate(view: SessionView, imageChanged: boolean): void;
    arcNotice(text: string): void;
    arcMode(surface: Surface, reset: boolean): void;
    arcHide(revision: number): void;
    arcReady(): void;
    arcTools(tools: ToolView[]): void;
    arcSettings(view: SettingsView, open: boolean): void;
  }
}

const element = (id: string) => document.getElementById(id)!;
const input = element("input") as HTMLTextAreaElement;
const settings = createSettingsView(input);
window.arcSettings = settings.update;
const include = element("include") as HTMLInputElement;
const dialog = element("confirm") as HTMLDialogElement;
const thread = element("thread");
const scope = element("scope") as HTMLButtonElement;
draggable(document.querySelector("header")!);
let image: string | undefined;
let sequence = -1;
let pending: number | undefined;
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
    const node = nodes[i] ?? document.createElement("article");
    node.className = line.role;
    if (node.textContent !== line.text) {
      node.textContent = line.text;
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

/** 只渲染宿主给出的快照。模型回答和预览均使用纯文本。 */
window.arcUpdate = (view, imageChanged) => {
  if (view.sequence <= sequence) {
    return;
  }
  const first = sequence < 0;
  sequence = view.sequence;
  running = view.running?.id;
  const busy = !!view.running;
  element("echoLabel").textContent = busy
    ? "回答中"
    : view.status === "回答完成"
      ? "已回答"
      : "Arc";

  renderMessages(view);
  if (first || busy || wasRunning || (!view.history.length && !view.draft && !view.status)) {
    input.value = view.draft;
  }
  settings.session(view);
  input.readOnly = busy;
  element("send").hidden = busy;
  element("stop").hidden = !busy;
  document.body.classList.toggle("busy", busy);
  for (const button of element("tools").querySelectorAll("button")) {
    button.disabled = busy;
  }
  // 只有发送确认需要展示完整目的地，常驻标题和悬停提示不带服务地址。
  const model = view.target.split(" · ", 1)[0]!;
  element("target").textContent = model;
  showModelIcon(model);
  element("status").textContent = view.status;

  if (imageChanged) {
    image = view.image;
    setImage("preview", image);
    element("attachment").hidden = !image;
  }
  scope.disabled = busy;
  scope.textContent =
    (view.history.length ? view.history.length / 2 + " 轮前文" : "仅本轮") +
    (image ? " · 1 张选区" : "");

  pending = view.preview?.id;
  if (view.preview) {
    element("historyChoice").hidden = view.history.length === 0;
    include.checked = view.preview.messages.length > 1;
    (element("allow") as HTMLButtonElement).disabled = false;
    const rows = view.preview.messages.map((m) => (m.role === "user" ? "我　" : "Arc　") + m.text);
    element("details").textContent = [view.target, ...rows].join("\n\n");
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

  if (wasRunning && !busy && !dialog.open && !settings.dialog.open) {
    input.focus();
  }
  wasRunning = busy;
};
window.arcNotice = (text) => {
  element("status").textContent = text;
};

/** 宿主决定工具清单，按钮只发回工具标识。 */
window.arcTools = (tools) => {
  const toolbar = element("tools");
  const template = element("toolButton") as HTMLTemplateElement;
  toolbar.replaceChildren();
  for (const tool of tools) {
    const button = template.content.firstElementChild!.cloneNode(true) as HTMLButtonElement;
    button.id = tool.id;
    button.querySelector("span")!.textContent = tool.label;
    button.disabled = !!running;
    button.onclick = () => send("tool", tool.id);
    toolbar.append(button);
  }
};

const motion = createMotion(send);
window.arcHide = (revision) => {
  settings.dialog.close();
  motion.hide(revision);
};
window.arcReady = () => {
  // 隐藏窗口可能暂停动画帧，字体完成后直接通知宿主，不依赖首帧回调。
  void document.fonts.ready.then(() => send("ready"));
};

/** 两个入口共用一个输入框。切换时沿用已有草稿和选区。 */
window.arcMode = (surface, reset) => {
  document.body.classList.toggle("quick", surface.quick);
  motion.show(surface, reset);
  if (!dialog.open && !settings.dialog.open) {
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
  if (event.key === "Escape" && !event.isComposing && !dialog.open && !settings.dialog.open) {
    event.preventDefault();
    collapse();
  }
});

input.oninput = () => send("draft", input.value);
// 禁止拖入文件或网址触发页面导航。图片只能经宿主选区进入本轮。
window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", (event) => event.preventDefault());

/** 编辑器只能提交当前显示的回合，窗口外的选区和前文由宿主补齐。 */
function submit(action: "submit" | "review") {
  if (!running && !pending && sequence >= 0) {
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
element("remove").onclick = () => send("remove");
element("stop").onclick = () => send("stop", running);
element("reset").onclick = () => {
  send("reset");
  input.focus();
};
include.onchange = () => {
  (element("allow") as HTMLButtonElement).disabled = true;
  send(include.checked ? "include" : "exclude", pending);
};
element("back").onclick = () => send("reject", pending);
element("allow").onclick = () => send("confirm", pending);
dialog.oncancel = (event) => {
  event.preventDefault();
  send("reject", pending);
};
