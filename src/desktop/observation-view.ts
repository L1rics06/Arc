import type { Observation } from "../data/observations";
import { send } from "./bridge";
import type { ObservationView } from "./observation-controller";

const steps = [1, 5, 15];

export interface ObservationPanel {
  tab: HTMLButtonElement;
  section: HTMLElement;
  /** 刷新状态和记录树，仅在授权范围与版本均未变化时保留勾选。 */
  update(view: ObservationView): void;
  /** 视图缺失或页面关闭时清空记录与同意状态。 */
  reset(): void;
}

/** 记录里的来源类别。早期按进程观察时留下的记录仍按原进程名显示。 */
function source(app: string) {
  return app === "desktop" ? "桌面" : app;
}

/** “记忆”分区：后台静默观察的逐次授权表单、运行状态与本机摘要记录树。 */
export function createObservationPanel(openPlugins: () => void): ObservationPanel {
  let latest: ObservationView | undefined;
  let minutes = 5;
  let approved: { minutes: number; target: string; revision: number } | undefined;
  let shown = "";
  let clearArmed = false;

  const tab = document.createElement("button");
  tab.type = "button";
  tab.textContent = "记忆";
  tab.dataset.page = "observation";
  tab.setAttribute("aria-pressed", "false");

  const section = document.createElement("section");
  section.id = "observation";
  section.hidden = true;
  const title = document.createElement("h3");
  title.textContent = "后台观察";
  section.append(title);

  // 状态与发送目标：两个只读行组成一组，停止按钮只在观察中可见。
  const statusTitle = document.createElement("strong");
  statusTitle.textContent = "未开启";
  const statusDetail = document.createElement("small");
  const progress = document.createElement("small");
  progress.hidden = true;
  statusDetail.textContent = "选择间隔并同意后开始。";
  const statusText = document.createElement("span");
  statusText.className = "description";
  statusText.append(statusTitle, statusDetail, progress);
  const stop = document.createElement("button");
  stop.type = "button";
  stop.textContent = "停止";
  stop.hidden = true;
  stop.style.cssText = "flex:none;height:28px;font-size:13px;padding:0 12px;background:#ffffff20;";
  stop.onclick = () => command({ op: "stop" });
  const plugins = document.createElement("button");
  plugins.type = "button";
  plugins.textContent = "插件开关";
  plugins.hidden = true;
  plugins.onclick = openPlugins;
  const statusRow = document.createElement("div");
  statusRow.className = "setting";
  statusRow.style.cssText = "min-height:0;padding:12px 14px;";
  statusRow.append(statusText, stop, plugins);
  const targetTitle = document.createElement("strong");
  targetTitle.textContent = "发送目标";
  const targetDetail = document.createElement("small");
  targetDetail.textContent = "未绑定模型";
  const targetText = document.createElement("span");
  targetText.className = "description";
  targetText.append(targetTitle, targetDetail);
  const targetRow = document.createElement("div");
  targetRow.className = "setting";
  targetRow.style.cssText = "min-height:0;padding:12px 14px;";
  targetRow.append(targetText);
  const statusGroup = document.createElement("div");
  statusGroup.className = "group";
  statusGroup.append(statusRow, targetRow);
  section.append(statusGroup);

  // 命令统一走 settings 桥并附带最新 revision；还没拿到视图时不发送。
  function command(payload: {
    op: "start" | "stop" | "remove" | "clear";
    minutes?: number;
    id?: number;
    target?: string;
  }) {
    if (!latest) {
      return;
    }
    send("settings", { kind: "observation", revision: latest.revision, ...payload });
  }

  // 表单：间隔、同意说明与开始按钮。范围固定为主显示器桌面，不需要再填写应用。
  const minutesRow = document.createElement("div");
  minutesRow.style.cssText = "display:flex;align-items:center;gap:6px;";
  const minutesTitle = document.createElement("span");
  minutesTitle.textContent = "间隔";
  minutesTitle.style.cssText = "font-size:13px;color:var(--muted);";
  minutesRow.append(minutesTitle);
  const minutesButtons: HTMLButtonElement[] = [];
  for (const step of steps) {
    const choice = document.createElement("button");
    choice.type = "button";
    choice.textContent = `${step} 分钟`;
    choice.dataset.minutes = String(step);
    choice.setAttribute("aria-pressed", "false");
    choice.style.cssText = "height:28px;font-size:13px;padding:0 10px;background:var(--press);";
    choice.onclick = () => {
      minutes = step;
      refresh();
    };
    minutesButtons.push(choice);
    minutesRow.append(choice);
  }

  const scopeTitle = document.createElement("strong");
  scopeTitle.textContent = "观察范围";
  const scopeDetail = document.createElement("small");
  scopeDetail.textContent = "主显示器上可见的全部内容，Arc 自己的窗口会被遮住。";
  const scopeText = document.createElement("span");
  scopeText.className = "description";
  scopeText.append(scopeTitle, scopeDetail);
  const scopeRow = document.createElement("div");
  scopeRow.className = "setting";
  scopeRow.style.cssText = "min-height:0;padding:12px 14px;";
  scopeRow.append(scopeText);

  const consentText = document.createElement("p");
  consentText.style.cssText = "font-size:12px;line-height:1.65;color:var(--muted);";
  consentText.textContent =
    "开启后立即截取一次主显示器画面，之后按所选间隔继续。画面里可能有任何窗口、标签页和通知，每次都会尝试发给上方模型，可能计费。" +
    "本机只保存摘要（最多 100 条、30 天），不保存原图。授权仅本次运行有效。";
  const consent = document.createElement("input");
  consent.type = "checkbox";
  consent.style.flex = "none";
  consent.addEventListener("change", () => {
    approved =
      consent.checked && latest
        ? { minutes, target: latest.target, revision: latest.revision }
        : undefined;
    refresh();
  });
  const consentLabel = document.createElement("label");
  consentLabel.className = "toggle";
  consentLabel.style.cssText = "font-size:13px;gap:8px;";
  consentLabel.append(consent, document.createTextNode("我已了解并同意上述发送范围"));
  const consentBox = document.createElement("div");
  consentBox.style.cssText = "display:flex;flex-direction:column;gap:6px;";
  consentBox.append(consentText, consentLabel);

  const agree = document.createElement("button");
  agree.type = "button";
  agree.className = "primary";
  agree.textContent = "同意并开始";
  agree.disabled = true;
  agree.onclick = () => {
    // 提交前重新核对范围，按钮连击不能沿用旧同意。
    refresh();
    if (!approved || agree.disabled) {
      return;
    }
    const scope = approved;
    approved = undefined;
    refresh();
    command({ op: "start", minutes: scope.minutes, target: scope.target });
  };
  const formHint = document.createElement("small");
  formHint.style.cssText = "flex:1;min-width:0;font-size:12px;line-height:1.5;color:var(--muted);";
  const startRow = document.createElement("div");
  startRow.style.cssText = "display:flex;align-items:center;gap:10px;";
  startRow.append(agree, formHint);

  const form = document.createElement("div");
  form.style.cssText = "display:flex;flex-direction:column;gap:11px;padding:13px 14px;";
  form.append(minutesRow, consentBox, startRow);
  const formGroup = document.createElement("div");
  formGroup.className = "group";
  formGroup.append(form);
  const scopeGroup = document.createElement("div");
  scopeGroup.className = "group";
  scopeGroup.append(scopeRow);
  section.append(scopeGroup, formGroup);

  // 记录区：分类 → 主题两级树，叶子可单删，底部二次确认后整体清空。
  const recordTitle = document.createElement("h3");
  recordTitle.textContent = "观察记录";
  const recordNote = document.createElement("p");
  recordNote.className = "settings-note";
  recordNote.textContent =
    "记录是模型的推测，可能不准确，不构成既定偏好。删除或清空会停止观察，无法撤回已发送的截图。";
  const list = document.createElement("div");
  list.className = "group";
  const empty = document.createElement("p");
  empty.className = "settings-note";
  empty.textContent = "暂无记录。";
  const footerHint = document.createElement("small");
  footerHint.style.cssText = "flex:1;min-width:0;font-size:12px;color:var(--muted);";
  const clear = document.createElement("button");
  clear.type = "button";
  clear.textContent = "清空记录";
  clear.style.cssText =
    "flex:none;height:28px;font-size:13px;padding:0 12px;background:var(--press);";
  clear.onclick = () => {
    if (!latest?.items.length) {
      return;
    }
    if (!clearArmed) {
      clearArmed = true;
      clear.textContent = "再点一次确认清空";
      return;
    }
    clearArmed = false;
    clear.textContent = "清空记录";
    command({ op: "clear" });
  };
  const footerRow = document.createElement("div");
  footerRow.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;gap:10px;margin:10px 4px 0;";
  footerRow.append(footerHint, clear);
  section.append(recordTitle, recordNote, list, empty, footerRow);

  /** 把记录折叠为分类 → 主题两级树，叶子显示摘要、来源与时间。 */
  function renderTree(items: Observation[]) {
    const tree = new Map<string, Map<string, Observation[]>>();
    for (const item of items) {
      const topics = tree.get(item.category) ?? new Map<string, Observation[]>();
      const bucket = topics.get(item.topic) ?? [];
      bucket.push(item);
      topics.set(item.topic, bucket);
      tree.set(item.category, topics);
    }
    list.replaceChildren();
    for (const [category, topics] of tree) {
      const head = document.createElement("div");
      head.textContent = category;
      head.style.cssText = "padding:10px 14px 3px;font-size:13px;font-weight:560;";
      list.append(head);
      for (const [topic, bucket] of topics) {
        const branch = document.createElement("div");
        branch.textContent = topic;
        branch.style.cssText = "padding:0 14px 4px;font-size:12px;color:var(--muted);";
        list.append(branch);
        for (const item of bucket) {
          list.append(leafRow(item));
        }
      }
    }
    empty.hidden = items.length > 0;
    footerHint.textContent = items.length
      ? `共 ${items.length} 条，只保留最近 100 条 / 30 天。`
      : "";
  }

  function leafRow(item: Observation) {
    const row = document.createElement("div");
    row.style.cssText =
      "display:flex;align-items:flex-start;gap:8px;padding:9px 14px;border-top:1px solid #ffffff0f;";
    const summary = document.createElement("div");
    summary.style.cssText =
      "flex:1;min-width:0;font-size:13px;line-height:1.55;overflow-wrap:anywhere;";
    summary.textContent = item.summary;
    const meta = document.createElement("small");
    meta.style.cssText = "display:block;margin-top:2px;font-size:11.5px;color:var(--muted);";
    meta.textContent = `来源 ${source(item.app)} · ${format(item.at)}`;
    summary.append(meta);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "删除";
    remove.style.cssText =
      "flex:none;height:26px;font-size:12px;padding:0 9px;background:var(--press);";
    remove.onclick = () => command({ op: "remove", id: item.id });
    row.append(summary, remove);
    return row;
  }

  function format(at: number) {
    const date = new Date(at);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  /** 对比勾选时的范围。即使显示名称不变，重连后的模型也需要重新同意。 */
  function refresh() {
    const view = latest;
    consent.disabled = !view?.enabled || !view.available || view.active;
    if (
      consent.disabled ||
      !consent.checked ||
      approved?.minutes !== minutes ||
      approved.target !== view?.target ||
      approved.revision !== view?.revision
    ) {
      approved = undefined;
      consent.checked = false;
    }
    agree.disabled = !approved;
    plugins.hidden = !view || view.enabled;
    targetRow.hidden = !view?.enabled;
    scopeGroup.hidden = !view?.enabled;
    formGroup.hidden = !view?.enabled || view.active;
    formHint.textContent =
      view && !view.available ? "请在“模型”页选择支持图片的模型，并检查记忆是否可用。" : "";
    for (const choice of minutesButtons) {
      const selected = Number(choice.dataset.minutes) === minutes;
      choice.setAttribute("aria-pressed", String(selected));
      choice.style.background = selected ? "var(--accent)" : "var(--press)";
      choice.style.color = selected ? "var(--on-accent, #102030)" : "";
    }
  }

  /** 仅重建变化的记录，换版或新增记录时重新确认清空范围。 */
  function update(view: ObservationView) {
    const signature = view.items.map((item) => item.id).join(",");
    if (signature !== shown || view.revision !== latest?.revision) {
      clearArmed = false;
      clear.textContent = "清空记录";
    }
    latest = view;
    footerRow.hidden = !view.items.length;
    if (signature !== shown) {
      shown = signature;
      renderTree(view.items);
    }

    // 窗口重建或从托盘恢复时以宿主实际范围为准，停止后保留该范围，但仍需再次同意。
    if (view.active) {
      minutes = view.minutes;
    }
    statusTitle.textContent = !view.enabled
      ? "窥屏插件已关闭"
      : view.active
        ? "正在观察"
        : "未开启";
    progress.hidden = !view.active;
    const next = view.nextCheck
      ? new Date(view.nextCheck).toLocaleTimeString("zh-CN", { hour12: false })
      : undefined;
    progress.textContent = `已发起 ${view.attempts ?? 0} 次分析${next ? " · 下次检查 " + next : ""}`;
    statusDetail.textContent = view.active
      ? `每 ${view.minutes} 分钟观察一次桌面${view.note ? ` · ${view.note}` : ""}`
      : view.note || "选择间隔并同意后开始。";
    stop.hidden = !view.active;
    targetDetail.textContent = view.target || "请先在“模型”页选择支持图片的模型";
    refresh();
  }

  function reset() {
    latest = undefined;
    progress.hidden = true;
    shown = "";
    clearArmed = false;
    clear.textContent = "清空记录";
    list.replaceChildren();
    empty.hidden = false;
    footerRow.hidden = true;
    footerHint.textContent = "";
    approved = undefined;
    statusTitle.textContent = "未开启";
    statusDetail.textContent = "选择间隔并同意后开始。";
    stop.hidden = true;
    targetDetail.textContent = "未绑定模型";
    refresh();
  }

  return { tab, section, update, reset };
}
