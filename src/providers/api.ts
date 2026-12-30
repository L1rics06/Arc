/** 可保存的连接参数。密钥只在宿主构造请求时单独提供。 */
export interface ApiProfile {
  protocol: "openai" | "messages";
  endpoint: string;
  model: string;
  auth: "bearer" | "x-api-key" | "none";
  textOnly: boolean;
}

export function isLoopback(url: URL) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

/** 兼容服务根地址、版本目录和完整接口。拒绝 URL 中的账号、查询串与片段。 */
export function apiEndpoint(value: string, protocol: ApiProfile["protocol"]) {
  const raw = value.trim();
  if (!/^https?:\/\//i.test(raw) || /[\s\\?#@]/.test(raw) || raw.length > 512) {
    return;
  }
  const url = URL.parse(raw);
  if (!url || (url.protocol !== "https:" && !isLoopback(url))) {
    return;
  }

  const suffix = protocol === "openai" ? "/chat/completions" : "/messages";
  const path = url.pathname.replace(/\/+$/, "");
  if (/\/(chat\/completions|messages)$/.test(path) && !path.endsWith(suffix)) {
    return;
  }
  url.pathname = !path ? "/v1" + suffix : /\/v\d+$/.test(path) ? path + suffix : path;
  return url;
}

/** 设置页提交和重启恢复都从白名单重建连接，不能夹带凭据或工具能力。 */
export function readApi(value: unknown): ApiProfile | undefined {
  if (!value || typeof value !== "object") {
    return;
  }
  const { endpoint, protocol, auth, model, textOnly } = value as Record<string, unknown>;
  if (
    typeof endpoint !== "string" ||
    (protocol !== "messages" && protocol !== "openai") ||
    typeof model !== "string" ||
    !/^[a-zA-Z0-9_.:/-]{1,100}$/.test(model.trim()) ||
    typeof textOnly !== "boolean"
  ) {
    return;
  }

  const url = apiEndpoint(endpoint, protocol);
  if (
    !url ||
    url.href.length > 512 ||
    !(
      auth === "bearer" ||
      (protocol === "messages" && auth === "x-api-key") ||
      (auth === "none" && isLoopback(url))
    )
  ) {
    return;
  }
  return { endpoint: url.href, protocol, model: model.trim(), auth, textOnly };
}

/** 同一接口换型号可沿用密钥，换路径、协议或认证方式时必须重新输入。 */
export function sameApiService(a: ApiProfile | undefined, b: ApiProfile) {
  return a?.endpoint === b.endpoint && a.protocol === b.protocol && a.auth === b.auth;
}
