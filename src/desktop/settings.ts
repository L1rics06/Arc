import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Model } from "../chat/contracts";
import { type HarnessSettings, readHarness } from "../chat/harness";
import { type Persona, readPersona } from "../chat/persona";
import { type DisplayPlugin, isId } from "../contracts";
import { type ApiProfile, readApi } from "../providers/api";
import { configuredModel, connect, deepseek } from "../providers/model";
import type { ObservationView } from "./observation-controller";
import { defaultCaptureShortcut, defaultShortcut, normalizeAccelerator } from "./shortcut";

const ids = ["deepseek-flash", "deepseek-v4-pro", "glm", "custom", "api"] as const;
export type ModelId = (typeof ids)[number];
export type Preferences = {
  persona?: Persona;
  display?: string;
  harness?: HarnessSettings;
  model?: ModelId;
  shortcut?: string;
  captureShortcut?: string;
  api?: ApiProfile;
  switches: Record<string, boolean>;
};

export type SwitchView = {
  id: string;
  group: "general" | "plugins";
  icon: "background" | "dock" | "crop" | "screen" | "eye" | "appearance";
  label: string;
  hint: string;
  enabled: boolean;
  required?: boolean;
};

export interface SettingsView {
  display: string;
  displays: Pick<DisplayPlugin, "id" | "label" | "preview">[];
  traits?: string;
  harness: HarnessSettings;
  searchProvider: string;
  chat: { sequence: number; busy: boolean; history: boolean };
  /** 当前唤起快捷键的展示文字，由宿主按规范组合键生成。 */
  shortcut: string;
  captureShortcut: string;
  shortcutActive: boolean;
  captureActive: boolean;
  api?: ApiProfile;
  apiReady: boolean;
  explicitApi: boolean;
  switches: SwitchView[];
  models: { id: ModelId; name: string; detail: string; selected: boolean }[];
  managedKey: boolean;
  notice: string;
  observation?: ObservationView;
}

/** 必选槽位只展示当前绑定，切换提供者走专用入口，不提供卸载操作。 */
export type Setting = Omit<SwitchView, "enabled" | "required"> &
  (
    | { required: true }
    | {
        required?: false;
        read(): boolean;
        apply(enabled: boolean): void | Promise<void>;
      }
  );

/** 页面只收到声明和当前值。读写函数留在宿主，停用后的能力仍能在设置里重新打开。 */
export function switches(entries: Setting[]) {
  const registry = new Map(entries.map((item) => [item.id, item]));
  if (registry.size !== entries.length) {
    throw new Error("设置标识重复");
  }
  return {
    list(): SwitchView[] {
      return entries.map((item) => {
        const { id, group, icon, label, hint } = item;
        return {
          id,
          group,
          icon,
          label,
          hint,
          required: !!item.required,
          enabled: item.required || item.read(),
        };
      });
    },
    async change(id: unknown, enabled: unknown) {
      const option = typeof id === "string" && registry.get(id);
      if (!option || option.required || typeof enabled !== "boolean") {
        return false;
      }
      if (option.read() !== enabled) {
        await option.apply(enabled);
      }
      return true;
    },
  };
}

/** 每个连接独立校验凭据。启动时显式环境配置优先，记住的型号失效时不自动改投其他服务。 */
export function modelCatalog(
  env: Readonly<Record<string, string | undefined>>,
  stored: string | undefined,
  preferred?: ModelId,
  glm = configuredModel({}),
  api?: ApiProfile,
  token?: string,
) {
  const models = new Map<ModelId, Model>();
  const key = env.DEEPSEEK_API_KEY ?? stored;
  if (key?.trim()) {
    models.set("deepseek-flash", deepseek(key));
    models.set("deepseek-v4-pro", deepseek(key, "deepseek-v4-pro"));
  }
  if (glm) {
    models.set("glm", glm);
  }

  const explicit = [
    env.ARC_PROVIDER,
    env.ARC_ENDPOINT,
    env.ARC_MODEL,
    env.ARC_API_KEY,
    env.ARC_PROTOCOL,
  ].some((v) => v !== undefined);
  let initial: ModelId | undefined = preferred;
  if (explicit) {
    const entry = configuredModel(env, () => stored);
    initial = undefined;
    if (entry && env.ARC_PROVIDER === "deepseek") {
      initial = env.ARC_MODEL === "deepseek-v4-pro" ? "deepseek-v4-pro" : "deepseek-flash";
    } else if (entry) {
      models.set("custom", entry);
      initial = "custom";
    }
  } else if (!initial) {
    initial = key !== undefined ? "deepseek-flash" : "glm";
  }

  if (api && (api.auth === "none" || token)) {
    models.set("api", connect({ ...api, token: api.auth === "none" ? "" : token! }));
  }
  return { models, explicit, initial: initial && models.has(initial) ? initial : undefined };
}

/** 模型列表只投影型号和来源。API 编辑器另取可编辑字段，环境变量连接和凭据始终留在宿主。 */
export function modelOptions(
  models: ReadonlyMap<ModelId, Model>,
  selected: ModelId | undefined,
): SettingsView["models"] {
  return Array.from(models, ([id, entry]) => ({
    id,
    name: entry.target.split(" · ", 1)[0]!,
    detail:
      id === "api"
        ? "自定义 API · " + (entry.textOnly ? "仅文字" : "文字与截图")
        : id === "custom"
          ? "环境变量 · ARC_MODEL"
          : id === "glm"
            ? "Claude Code · GLM Flash"
            : entry.textOnly
              ? "DeepSeek · 仅文字"
              : "DeepSeek · 文字与截图",
    selected: selected === id,
  }));
}

/** 只读取已知的运行参数、人格偏好、快捷键、开关与预设标识，缺失、损坏或版本不兼容时回到默认设置。 */
export function preferenceStore(
  path = join(
    process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
    "Arc",
    "settings.json",
  ),
) {
  function read(): Preferences {
    const result: Preferences = { switches: {} };
    try {
      const data = JSON.parse(readFileSync(path, "utf8"));
      if (data?.version === 1) {
        if (isId(data.display)) {
          result.display = data.display;
        }
        const harness = readHarness(data.harness);
        if (harness) {
          result.harness = harness;
        }
        const persona = readPersona(data.traits);
        if (persona) {
          result.persona = persona;
        }
        const shortcut = normalizeAccelerator(data.shortcut);
        if (shortcut) {
          result.shortcut = shortcut;
        }
        const captureShortcut = normalizeAccelerator(data.captureShortcut);
        if (captureShortcut) {
          result.captureShortcut = captureShortcut;
        }
        const api = readApi(data.api);
        if (api) {
          result.api = api;
        }
        if (ids.includes(data.model)) {
          result.model = data.model;
        }
        for (const [key, value] of Object.entries(data.switches ?? {})) {
          if (typeof value === "boolean" && /^[a-z][a-z0-9.-]{0,63}$/.test(key)) {
            result.switches[key] = value;
          }
        }
      }
    } catch {
      // 首次启动和损坏文件都不影响打开聊天窗口。
    }
    return result;
  }

  /** 沿用旧版偏好格式，新增字段可选，只持久化通过校验的运行参数。 */
  function save(
    model: ModelId | undefined,
    items: SwitchView[],
    persona?: Persona,
    shortcut?: string,
    harness?: HarnessSettings,
    display?: string,
    captureShortcut?: string,
    api?: ApiProfile,
  ) {
    // 必选槽位只保存提供者标识，避免额外的布尔值与实际绑定冲突。
    const switches = Object.fromEntries(
      items.filter((item) => !item.required).map((item) => [item.id, item.enabled]),
    );
    const temp = path + "." + process.pid + ".tmp";
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(
        temp,
        JSON.stringify(
          {
            version: 1,
            model,
            switches,
            harness: readHarness(harness),
            display: isId(display) ? display : undefined,
            shortcut: shortcut !== defaultShortcut ? shortcut : undefined,
            captureShortcut:
              captureShortcut !== defaultCaptureShortcut ? captureShortcut : undefined,
            api: readApi(api),
            traits: persona?.traits,
          },
          null,
          2,
        ) + "\n",
        "utf8",
      );
      renameSync(temp, path);
      return true;
    } catch {
      try {
        rmSync(temp, { force: true });
      } catch {
        /* 清理失败也要把未保存状态交给界面。 */
      }
      return false;
    }
  }
  return { read, save };
}
