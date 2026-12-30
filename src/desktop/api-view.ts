import { apiEndpoint, isLoopback, readApi, sameApiService } from "../providers/api";
import type { SettingsView } from "./settings";

const input = (id: string) => document.getElementById("api-" + id) as HTMLInputElement;
const select = (id: string) => document.getElementById("api-" + id) as HTMLSelectElement;

/** 只编辑公开参数。密钥输入和持久化均由宿主负责。 */
export function createApiView(submit: (command: object, confirm?: string) => void) {
  const protocol = select("protocol");
  const auth = select("auth");
  const endpoint = input("endpoint");
  const model = input("model");
  const images = input("images");
  const replace = input("replace");
  const save = document.getElementById("api-save") as HTMLButtonElement;
  const remove = document.getElementById("api-remove") as HTMLButtonElement;
  const destination = document.getElementById("api-destination")!;
  const notice = document.getElementById("api-notice")!;
  let view: SettingsView;

  function profile() {
    return readApi({
      protocol: protocol.value,
      endpoint: endpoint.value,
      model: model.value,
      auth: auth.value,
      textOnly: !images.checked,
    });
  }

  /** 展示与宿主实际使用相同的请求地址。换服务时不能暗示旧密钥仍可沿用。 */
  function refresh() {
    const messages = protocol.value === "messages";
    const url = apiEndpoint(endpoint.value, messages ? "messages" : "openai");
    endpoint.placeholder = messages ? "https://api.anthropic.com/v1" : "https://api.openai.com/v1";
    destination.textContent = url
      ? "请求地址 · " + url.href
      : endpoint.value
        ? "请核对地址和协议，远程接口须用 HTTPS，地址不能含密钥或查询参数。"
        : "远程服务使用 HTTPS，本机也可用 HTTP。";
    auth.querySelector<HTMLOptionElement>('[value="x-api-key"]')!.disabled = !messages;
    auth.querySelector<HTMLOptionElement>('[value="none"]')!.disabled = !url || !isLoopback(url);
    if (auth.selectedOptions[0]?.disabled) {
      auth.value = messages ? "x-api-key" : "bearer";
    }

    const api = profile();
    const reuse = api && api.auth !== "none" && view.apiReady && sameApiService(view.api, api);
    replace.parentElement!.hidden = !reuse;
    save.disabled = view.chat.busy || !api;
    save.textContent =
      api?.auth === "none" || (reuse && !replace.checked) ? "保存并启用" : "输入密钥并启用…";
    remove.hidden = !view.api;
    remove.disabled = view.chat.busy;
    const hints = [];
    if (view.chat.busy) {
      hints.push("请先结束当前请求或预览。");
    } else if (model.value && !api && url) {
      hints.push("模型 ID 可用字母、数字和 _ . : / -，最多 100 个字符。");
    } else if (view.api && !view.apiReady) {
      hints.push("未找到此连接的密钥，请重新配置。");
    }
    if (view.explicitApi) {
      hints.push("重启时优先使用 ARC 环境变量。");
    }
    notice.textContent = hints.join(" ");
  }

  protocol.onchange = () => {
    auth.value = protocol.value === "messages" ? "x-api-key" : "bearer";
    refresh();
  };
  for (const field of [endpoint, model, auth, replace]) {
    field.oninput = refresh;
  }
  save.onclick = () => {
    const api = profile();
    if (!api || view.chat.busy) {
      return;
    }
    submit(
      { kind: "api", op: "save", profile: api, replace: replace.checked },
      view.chat.history
        ? "启用 " + api.model + " 将开始新对话。原记录不会发给新连接，草稿和附件会保留。"
        : undefined,
    );
  };
  remove.onclick = () => {
    const active = view.models.some((item) => item.id === "api" && item.selected);
    submit(
      { kind: "api", op: "remove" },
      "移除自定义连接及其本机密钥？" + (active ? "将断开当前模型，保留历史和草稿。" : ""),
    );
  };

  // 仅在打开或宿主确认连接有变化时重填，避免聊天状态刷新打断输入。
  return (next: SettingsView, open: boolean) => {
    const api = next.api;
    if (open || !view || JSON.stringify(api) !== JSON.stringify(view.api)) {
      protocol.value = api?.protocol ?? "openai";
      auth.value = api?.auth ?? "bearer";
      endpoint.value = api?.endpoint ?? "";
      model.value = api?.model ?? "";
      images.checked = !api?.textOnly;
    }
    replace.checked = false;
    view = next;
    refresh();
  };
}
