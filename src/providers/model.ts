import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  ChatError,
  type ChatMessage,
  type Model,
  type Protocol,
  type ToolOptions,
} from "../chat/contracts";
import { type ApiProfile, isLoopback } from "./api";
import { streamEvents } from "./sse";
import { modelTools, readToolReply } from "./tool-reply";
import { decodeEvent, requestBody } from "./wire";

interface Connection {
  readonly endpoint: string;
  readonly model: string;
  readonly token: string;
  readonly protocol: Protocol;
  readonly screen?: boolean;
  readonly auth?: ApiProfile["auth"];
  readonly textOnly?: boolean;
}

type Environment = Readonly<Record<string, string | undefined>>;
type Transport = (url: URL, init: RequestInit) => Promise<Response>;

/** 固定官方地址与凭据来源，任何自定义服务都不能取得 DeepSeek 密钥。 */
export function deepseek(token: string, model = "deepseek-flash", transport?: Transport) {
  if (!token.trim() || !["deepseek-flash", "deepseek-v4-pro"].includes(model)) {
    throw new Error("DeepSeek 配置无效");
  }

  return connect(
    {
      endpoint: "https://api.deepseek.com/chat/completions",
      protocol: "deepseek",
      model,
      token: token.trim(),
      screen: model === "deepseek-flash",
    },
    transport,
  );
}

/** 独立配置优先。显式选择但缺少凭据时停止，不能悄悄借用其他提供方的密钥。 */
export function configuredModel(
  settings: Environment = process.env,
  stored?: () => string | undefined,
): Model | undefined {
  try {
    const { ARC_ENDPOINT, ARC_MODEL, ARC_API_KEY, ARC_PROTOCOL, ARC_PROVIDER, DEEPSEEK_API_KEY } =
      settings;
    if (ARC_PROVIDER !== undefined) {
      if (
        ARC_PROVIDER !== "deepseek" ||
        ARC_ENDPOINT !== undefined ||
        ARC_PROTOCOL !== undefined ||
        ARC_API_KEY !== undefined
      ) {
        return;
      }
      return deepseek(DEEPSEEK_API_KEY ?? stored?.() ?? "", ARC_MODEL);
    }
    if ([ARC_ENDPOINT, ARC_MODEL, ARC_API_KEY, ARC_PROTOCOL].some((v) => v !== undefined)) {
      if (
        !ARC_ENDPOINT ||
        !ARC_MODEL ||
        (ARC_PROTOCOL && !["openai", "messages"].includes(ARC_PROTOCOL))
      ) {
        return;
      }
      return connect({
        endpoint: ARC_ENDPOINT,
        model: ARC_MODEL,
        token: ARC_API_KEY ?? "",
        protocol: ARC_PROTOCOL === "openai" ? "openai" : "messages",
      });
    }

    const key = DEEPSEEK_API_KEY ?? stored?.();
    if (key !== undefined) {
      return deepseek(key);
    }

    const path = join(homedir(), ".claude", "settings.json");
    const { env } = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
    const model = env.ANTHROPIC_DEFAULT_HAIKU_MODEL.replace(/\[1m\]$/i, "");
    if (!/^glm-[\d.]+-flash$/i.test(model) || !env.ANTHROPIC_AUTH_TOKEN) {
      return;
    }

    return connect({
      endpoint: env.ANTHROPIC_BASE_URL.replace(/\/$/, "") + "/v1/messages",
      model,
      token: env.ANTHROPIC_AUTH_TOKEN,
      protocol: "messages",
      screen: true,
    });
  } catch {
    // 配置缺失或损坏时仍允许打开窗口和编辑草稿。
    return;
  }
}

/** 预览和实际发送使用同一份连接快照。拒绝重定向以免确认后换到另一个目的地。 */
export function connect(config: Connection, transport: Transport = fetch): Model {
  const { model, token, protocol } = config;
  const url = new URL(config.endpoint);
  const local = isLoopback(url);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
    (!local && !token) ||
    (config.auth === "none" && (!local || token)) ||
    (config.auth && config.auth !== "none" && !token) ||
    (config.auth === "x-api-key" && protocol !== "messages") ||
    typeof token !== "string" ||
    !/^[a-zA-Z0-9_.:/-]{1,100}$/.test(model)
  ) {
    throw new Error("模型配置无效");
  }

  const textOnly = !!config.textOnly || (protocol === "deepseek" && model !== "deepseek-flash");
  // 只有预设连接启用原生工具。自定义服务可能只支持文字和图片。
  const native = config.screen && !textOnly && protocol !== "openai" ? protocol : undefined;

  /** 共用 HTTP 层，普通回答与工具提议各自只发出一次请求。 */
  async function* request(body: object, signal: AbortSignal) {
    const headers = new Headers({
      "content-type": "application/json",
      accept: "text/event-stream",
    });
    if (token) {
      if (config.auth === "x-api-key") {
        headers.set("x-api-key", token);
      } else {
        headers.set("authorization", "Bearer " + token);
      }
    }
    if (protocol === "messages") {
      headers.set("anthropic-version", "2023-06-01");
    }

    const life = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
    life.throwIfAborted();
    const response = await transport(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: life,
      redirect: "error",
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      if (protocol === "deepseek") {
        const detail = new Map([
          [401, "DeepSeek 密钥无效，请重新配置。"],
          [402, "DeepSeek 账户余额不足。"],
          [429, "DeepSeek 请求频繁，请稍后再试。"],
        ]).get(response.status);
        if (detail) {
          throw new ChatError(detail);
        }
      }
      throw new ChatError("模型请求失败（HTTP " + response.status + "），请检查配置或稍后重试。");
    }

    yield* streamEvents(response.body, life);
  }

  /** 已带图片或没有可提议的工具时沿用普通问答。 */
  async function* respond(
    messages: readonly ChatMessage[],
    signal: AbortSignal,
    system?: string,
    maxTokens?: number,
    options: ToolOptions = { screen: true },
  ) {
    if (
      !native ||
      (!options.screen && !options.search) ||
      messages.some((message) => message.image !== undefined)
    ) {
      yield* generate(messages, signal, system, maxTokens);
      return;
    }
    const body = requestBody(protocol, model, messages, system, maxTokens);
    const events = request({ ...body, tools: modelTools(native, options) }, signal);
    yield* readToolReply(native, events, signal, options);
  }

  /** 文字、选区和获准的后台观察都经此路径发送，不请求任何工具。 */
  async function* generate(
    messages: readonly ChatMessage[],
    signal: AbortSignal,
    system?: string,
    maxTokens?: number,
  ) {
    if (textOnly && messages.some((message) => message.image !== undefined)) {
      throw new ChatError("当前模型只接收文字，请切换到支持图片的模型。");
    }

    for await (const data of request(
      requestBody(protocol, model, messages, system, maxTokens),
      signal,
    )) {
      const event = decodeEvent(protocol, data);
      if (event.text) {
        yield event.text;
      }
      if (event.done) {
        return;
      }
    }

    // 断流前的半段文字不能当作完整回答进入下一轮。
    throw new ChatError("回答意外中断，请重试。");
  }

  return Object.freeze<Model>({
    textOnly,
    target: model + " · " + url.origin,
    // 同一域名的不同网关路径必须分开续聊，只保存连接指纹，不含凭据。
    binding: new Bun.CryptoHasher("sha256")
      .update(JSON.stringify([protocol, model, url.href]))
      .digest("hex"),
    generate,
    respond: native ? respond : undefined,
  });
}
