import type { SessionView } from "../chat/contracts";
import { send } from "./bridge";
import { draggable } from "./drag";
import { showModelIcon } from "./model-icon";
import type { SettingsView, SwitchView } from "./settings";

const icons = {
  background: "M3 11a9 9 0 1 1 6 9.5 M3 5v6h6 M12 7v5l3 2",
  dock: "M8 6h8a6 6 0 0 1 0 12H8A6 6 0 0 1 8 6Z M8 12h.2 M15 12h1",
  crop: "M3 8V4h5m8 0h5v4m0 8v4h-5M8 20H3v-4M7 8h10v8H7Z",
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

/** 设置和聊天共用一个窗口，返回时保留编辑器、草稿和未发送的附件。 */
export function createSettingsView(input: HTMLTextAreaElement) {
  const dialog = element("preferences") as HTMLDialogElement;
  const confirm = element("confirm-switch");
  const tabs = document.querySelectorAll<HTMLButtonElement>("#sections button");
  let view: SettingsView | undefined;
  let pending: { id: string; sequence: number } | undefined;
  let sequence = -1;
  let history = false;
  let busy = false;

  draggable(dialog.querySelector("header")!);
  function cancel() {
    pending = undefined;
    confirm.hidden = true;
  }
  function page(id: string) {
    cancel();
    for (const tab of tabs) {
      const selected = tab.dataset.page === id;
      tab.setAttribute("aria-pressed", String(selected));
      element(tab.dataset.page!).hidden = !selected;
    }
    element("settings-body").scrollTop = 0;
  }

  for (const tab of tabs) {
    tab.onclick = () => page(tab.dataset.page!);
  }
  element("current-model").onclick = () => page("models");
  element("settings").onclick = () => send("settings", { kind: "open" });
  element("settings-back").onclick = () => dialog.close();
  dialog.onclose = () => {
    cancel();
    input.focus({ preventScroll: true });
  };
  dialog.oncancel = (event) => {
    if (pending) {
      event.preventDefault();
      cancel();
    }
  };
  element("credentials").onclick = () => send("settings", { kind: "key" });
  element("keep-chat").onclick = cancel;
  element("change-model").onclick = () => {
    if (pending && !busy) {
      send("settings", { kind: "model", ...pending, clear: true });
    }
    cancel();
  };

  function switchRow(item: SwitchView) {
    const control = row(item.label, item.hint, item.icon);
    control.id = "option-" + item.id;
    control.setAttribute("role", "switch");
    control.setAttribute("aria-checked", String(item.enabled));
    control.onclick = () =>
      send("settings", { kind: "toggle", id: item.id, enabled: !item.enabled });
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
        pending = { id: item.id, sequence };
        element("switch-message").textContent =
          "切换到 " + item.name + " 将清空当前对话。未发送的草稿和附件会保留。";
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
    const focused = dialog.open ? document.activeElement?.id : undefined;
    for (const group of ["general", "capabilities"]) {
      const items = view.switches.filter((item) => item.group === group);
      element(group + "-switches").replaceChildren(...items.map(switchRow));
    }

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
        ? "请选择已配置的模型，或先配置 DeepSeek。"
        : history
          ? "切换模型需开始新对话，旧记录不会发给新模型。"
          : "选择后立即生效。密钥由本机管理。";
    button("credentials").disabled = busy || history;
    button("credentials").hidden = view.managedKey;
    element("settings-status").textContent = view.notice;
    if (focused) {
      document.getElementById(focused)?.focus({ preventScroll: true });
    }
  }

  return {
    dialog,
    update(next: SettingsView, open: boolean) {
      view = next;
      cancel();
      render();
      if (open && !dialog.open) {
        page("general");
        dialog.showModal();
      }
    },
    session(next: SessionView) {
      sequence = next.sequence;
      const blocked = !!next.running || !!next.preview;
      if (busy !== blocked || history !== !!next.history.length) {
        busy = blocked;
        history = !!next.history.length;
        cancel();
        render();
      }
    },
  };
}
