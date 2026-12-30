import changelog from "../../CHANGELOG.md" with { type: "text" };
import { version } from "../../package.json";
import { choices, type HarnessSettings } from "../chat/harness";
import { defaultPersona } from "../chat/persona";
import { readReleases } from "../releases";
import { createApiView } from "./api-view";
import { send } from "./bridge";
import { draggable } from "./drag";
import { showModelIcon } from "./model-icon";
import { createObservationPanel } from "./observation-view";
import type { SettingsView, SwitchView } from "./settings";
import {
  defaultCaptureShortcut,
  defaultShortcut,
  heldModifiers,
  isModifierKey,
  normalizeAccelerator,
  pressedKey,
  shortcutKeys,
} from "./shortcut";

const icons = {
  background: "M3 11a9 9 0 1 1 6 9.5 M3 5v6h6 M12 7v5l3 2",
  dock: "M8 6h8a6 6 0 0 1 0 12H8A6 6 0 0 1 8 6Z M8 12h.2 M15 12h1",
  crop: "M3 8V4h5m8 0h5v4m0 8v4h-5M8 20H3v-4M7 8h10v8H7Z",
  screen: "M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM12 17v4M8 21h8",
  eye: "M2 12Q6 5 12 5t10 7q-4 7-10 7T2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  appearance: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 3v18M15 7l2 2m-2 2 3 3m-3 1 1 1",
};
const element = (id: string) => document.getElementById(id)!;
const button = (id: string) => element(id) as HTMLButtonElement;

/** 用宿主提供的纯文本生成说明。模型名、插件名都不参与构造 HTML。 */
function row(label: string, detail: string, icon?: SwitchView["icon"]) {
  const control = document.createElement("button");
  control.className = "setting";
  if (icon) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", icons[icon]);
    svg.append(path);
    control.append(svg);
  } else {
    const logo = document.createElement("span");
    logo.className = "mark";
    showModelIcon(label, logo);
    control.append(logo);
  }

  const name = document.createElement("strong");
  name.textContent = label;
  const hint = document.createElement("small");
  hint.textContent = detail;
  const text = document.createElement("span");
  text.className = "description";
  text.append(name, hint);
  control.append(text);
  return control;
}

/** 只展示随程序打包的纯文本更新说明，打开页面不查询网络。 */
function renderReleases() {
  const history = element("release-history");
  for (const release of readReleases(changelog, version)) {
    const article = document.createElement("article");
    const title = document.createElement("strong");
    const date = document.createElement("time");
    const list = document.createElement("ul");
    title.textContent = (release.version === version ? "当前版本  v" : "v") + release.version;
    date.textContent = release.date;
    for (const change of release.changes) {
      const item = document.createElement("li");
      item.textContent = change;
      list.append(item);
    }
    article.append(title, date, list);
    history.append(article);
  }
}

/** 独立设置页只接收模型选择所需的忙碌状态与版本，不获取对话文字和图片。 */
export function createSettingsView() {
  const root = element("preferences");
  const confirm = element("confirm-switch");
  const tabs = document.querySelectorAll<HTMLButtonElement>("#sections button");
  let view: SettingsView | undefined;
  let pending: object | undefined;
  let sequence = -1;
  let history = false;
  let busy = false;

  const fields = Object.keys(choices) as (keyof HarnessSettings)[];
  const labels = { auto: "自动", brief: "简短", study: "学习" };
  const units = { historyTurns: " 轮", maxTokens: " tokens", timeoutSeconds: " 秒" };
  for (const field of fields) {
    const select = element(field) as HTMLSelectElement;
    for (const value of choices[field]) {
      const label =
        typeof value === "string" ? labels[value] : value + units[field as keyof typeof units];
      select.add(new Option(label, String(value)));
    }
    select.onchange = () => {
      const value = field === "style" ? select.value : Number(select.value);
      send("settings", { kind: "harness", field, value });
    };
  }
  button("restore-harness").onclick = () => send("settings", { kind: "harness", field: "reset" });

  const traits = element("traits") as HTMLTextAreaElement;
  traits.placeholder = defaultPersona.traits;
  const save = button("save-persona");

  /** 只在打开或已保存的值变化时回填，避免状态刷新覆盖正在输入的性格。 */
  function refreshPersona() {
    traits.value = view?.traits ?? "";
    save.disabled = true;
    save.textContent = view?.traits ? "已保存" : "使用默认";
  }
  traits.oninput = () => {
    save.disabled = traits.value.trim() === (view?.traits ?? "");
    save.textContent = "保存";
  };
  save.onclick = () => send("settings", { kind: "persona", traits: traits.value.trim() });
  button("reset-persona").onclick = () => {
    refreshPersona();
    if (view?.traits) {
      send("settings", { kind: "persona", traits: "" });
    }
  };

  const bindings = [
    { id: "shortcut", control: button("hotkey"), fallback: defaultShortcut },
    { id: "captureShortcut", control: button("capture-hotkey"), fallback: defaultCaptureShortcut },
  ] as const;
  let recording: (typeof bindings)[number] | undefined;

  /** 两个快捷键共用一个录制状态，失焦或切页时恢复最后注册成功的值。 */
  function stopRecording() {
    if (recording) {
      const { id, control, fallback } = recording;
      control.classList.remove("recording");
      control.querySelector(".keys")!.textContent =
        view?.[id] ?? shortcutKeys(fallback).join(" + ");
      recording = undefined;
      send("settings", { kind: "record", enabled: false });
    }
  }

  for (const binding of bindings) {
    const { id, control, fallback } = binding;
    control.onclick = () => {
      const previous = recording;
      stopRecording();
      if (previous !== binding) {
        recording = binding;
        send("settings", { kind: "record", enabled: true });
        control.classList.add("recording");
        control.querySelector(".keys")!.textContent = "按下新的快捷键…";
      }
    };
    control.onblur = stopRecording;
    button(control.id + "-reset").onclick = () =>
      send("settings", { kind: "shortcut", id, accelerator: fallback });
  }
  window.addEventListener("blur", stopRecording);
  root.addEventListener(
    "keydown",
    (event) => {
      if (!recording) {
        return;
      }
      // 录制期间所有按键都归这里：Tab、空格和回车不能顺势触发别的按钮。
      event.preventDefault();
      event.stopPropagation();
      const { id, control } = recording;
      const held = heldModifiers(event);
      if (event.key === "Escape" && !held.length) {
        stopRecording();
        return;
      }

      const key = pressedKey(event);
      const accelerator = key ? normalizeAccelerator([...held, key].join("+")) : undefined;
      // 只按了修饰键就继续等；单独 Shift、裸按键或不支持的键不能做全局快捷键，同样留在录制状态。
      if (!accelerator) {
        control.querySelector(".keys")!.textContent = !key
          ? isModifierKey(event)
            ? [...held, "…"].join(" + ")
            : "不支持这个按键"
          : "请加上 Ctrl、Alt 或 Win";
        return;
      }
      stopRecording();
      send("settings", { kind: "shortcut", id, accelerator });
    },
    true,
  );

  draggable(root.querySelector("header")!);
  function cancel() {
    pending = undefined;
    confirm.hidden = true;
  }
  function page(id: string) {
    cancel();
    stopRecording();
    // 重新查询导航：记忆分区是在既有导航初始化之后动态插入的。
    for (const tab of document.querySelectorAll<HTMLButtonElement>("#sections button")) {
      const selected = tab.dataset.page === id;
      tab.setAttribute("aria-pressed", String(selected));
      element(tab.dataset.page!).hidden = !selected;
    }
    element("settings-body").scrollTop = 0;
    send("settings", { kind: "page", id });
  }

  for (const tab of tabs) {
    tab.onclick = () => page(tab.dataset.page!);
  }
  const observation = createObservationPanel(() => page("plugins"));
  element("sections").insertBefore(observation.tab, element("sections").lastElementChild);
  renderReleases();
  element("settings-body").append(observation.section);
  observation.tab.onclick = () => page("observation");
  element("current-model").onclick = () => page("models");
  function close() {
    cancel();
    stopRecording();
    observation.reset();
    traits.value = "";
    view = undefined;
    send("settings", { kind: "closed" });
  }
  element("settings-back").onclick = close;
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.isComposing && !event.repeat) {
      if (pending) {
        cancel();
      } else {
        close();
      }
    }
  });
  element("edit-api").onclick = () => page("api");
  const updateApi = createApiView((command, message) => {
    cancel();
    if (message) {
      pending = { ...command, sequence };
      element("switch-message").textContent = message;
      element("change-model").textContent =
        "确认" + ("op" in command && command.op === "remove" ? "移除" : "切换");
      confirm.hidden = false;
      button("keep-chat").focus();
    } else {
      send("settings", { ...command, sequence });
    }
  });
  element("api").addEventListener("input", cancel);
  element("credentials").onclick = () => send("settings", { kind: "key" });
  element("keep-chat").onclick = cancel;
  element("change-model").onclick = () => {
    if (pending && !busy) {
      send("settings", { ...pending, clear: true });
    }
    cancel();
  };

  function switchRow(item: SwitchView) {
    const control = row(item.label, item.hint, item.icon);
    control.id = "option-" + item.id;
    control.setAttribute("role", "switch");
    control.setAttribute("aria-checked", String(item.enabled));
    if (item.required) {
      control.disabled = true;
    } else {
      control.onclick = () =>
        send("settings", { kind: "toggle", id: item.id, enabled: !item.enabled });
    }
    return control;
  }

  function modelRow(item: SettingsView["models"][number]) {
    const control = row(item.name, item.detail);
    control.id = "model-" + item.id;
    control.setAttribute("aria-pressed", String(item.selected));
    control.disabled = busy;
    control.onclick = () => {
      cancel();
      if (item.selected || busy) {
        return;
      }
      if (history) {
        pending = { kind: "model", id: item.id, sequence };
        element("change-model").textContent = "新对话并切换";
        element("switch-message").textContent =
          "切换到 " + item.name + " 将开始新对话，切回原模型可续聊。未发送的草稿和附件会保留。";
        confirm.hidden = false;
        button("keep-chat").focus();
      } else {
        send("settings", { kind: "model", id: item.id, sequence });
      }
    };
    return control;
  }

  /** 更新已改动的设置，保留键盘焦点。流式文本变化不重建按钮。 */
  function render() {
    if (!view) {
      return;
    }
    const focused = document.activeElement?.id;
    for (const field of fields) {
      (element(field) as HTMLSelectElement).value = String(view.harness[field]);
    }
    element("search-provider").textContent =
      "Arc 会根据问题提议检索。当前使用 " +
      view.searchProvider +
      "。每次检索前可编辑关键词。设置环境变量 TAVILY_API_KEY 后重启可使用网页搜索。";
    for (const group of ["general", "plugins"]) {
      const items = view.switches.filter((item) => item.group === group);
      element(group + "-switches").replaceChildren(...items.map(switchRow));
    }

    const selected = view.display;
    const displays = view.displays.map(({ id, label, preview }) => {
      const control = document.createElement("button");
      control.id = "display-" + id;
      control.className = "setting";
      const sample = document.createElement("span");
      sample.className = "display-preview";
      sample.setAttribute("aria-hidden", "true");
      sample.style.backgroundColor = preview.background;
      sample.style.color = preview.ink;
      sample.style.setProperty("--bubble", preview.bubble);
      sample.append(
        document.createElement("i"),
        document.createElement("b"),
        document.createElement("b"),
      );
      control.append(sample, document.createTextNode(label));
      control.setAttribute("aria-pressed", String(id === selected));
      control.onclick = () => send("settings", { kind: "display", id });
      return control;
    });
    element("display-choices").replaceChildren(...displays);

    const current = view.models.find((item) => item.selected);
    element("current-model").querySelector("small")!.textContent = current?.name ?? "选择模型";
    showModelIcon(
      current?.name ?? "",
      element("current-model").querySelector<HTMLElement>(".mark")!,
    );
    element("model-choices").replaceChildren(...view.models.map(modelRow));
    element("model-note").textContent = busy
      ? "回答结束或停止后可以切换模型。"
      : !current
        ? "请选择已配置的模型，或前往 API 设置。"
        : history
          ? "切换模型需开始新对话，旧记录不会发给新模型。"
          : "选择后立即生效。密钥由本机管理。";
    button("credentials").disabled = busy || history;
    button("credentials").hidden = view.managedKey;
    element("settings-status").textContent = view.notice;
    for (const { id, control, fallback } of bindings) {
      const capture = id === "captureShortcut";
      const enabled = !capture || !!view.switches.find((item) => item.id === "capture")?.enabled;
      const active = capture ? view.captureActive : view.shortcutActive;
      control.disabled = !enabled;
      if (recording?.id !== id) {
        control.querySelector(".keys")!.textContent = view[id];
      }
      control.querySelector("small")!.textContent = !enabled
        ? "请先在插件开关中启用截图与标注"
        : !active
          ? "未注册成功，点击重新录制"
          : capture
            ? "框选后可标注，按 Enter 放入提问框"
            : "点击后按下新的组合键，Esc 取消";
      button(control.id + "-reset").hidden =
        !enabled || view[id] === shortcutKeys(fallback).join(" + ");
    }
    // 记忆视图缺失时清掉旧记录与勾选；存在时仅刷新显示，输入和滚动保持不变。
    if (view.observation) {
      observation.update(view.observation);
    } else {
      observation.reset();
    }
    if (focused) {
      document.getElementById(focused)?.focus({ preventScroll: true });
    }
  }

  return (next: SettingsView, open: boolean) => {
    const refresh = open || view?.traits !== next.traits;
    view = next;
    sequence = next.chat.sequence;
    history = next.chat.history;
    busy = next.chat.busy;
    updateApi(next, open);
    if (refresh) {
      refreshPersona();
    }
    cancel();
    render();
    if (open) {
      page("general");
      button("settings-back").focus();
    }
  };
}
