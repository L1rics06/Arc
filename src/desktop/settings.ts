import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Model } from "../chat/contracts";
import { configuredModel, deepseek } from "../providers/model";

const ids = ["deepseek-flash", "deepseek-v4-pro", "glm", "custom"] as const;
export type ModelId = (typeof ids)[number];
export type Preferences = { model?: ModelId; switches: Record<string, boolean> };

export type SwitchView = {
  id: string;
  group: "general" | "capabilities";
  icon: "background" | "dock" | "crop";
  label: string;
  hint: string;
  enabled: boolean;
};

export interface SettingsView {
  switches: SwitchView[];
  models: { id: ModelId; name: string; detail: string; selected: boolean }[];
  managedKey: boolean;
  notice: string;
}

export type Setting = Omit<SwitchView, "enabled"> & {
  read(): boolean;
  apply(enabled: boolean): void | Promise<void>;
};

/** 页面只收到声明和当前值。读写函数留在宿主，停用后的能力仍能在设置里重新打开。 */
export function switches(entries: Setting[]) {
  const registry = new Map(entries.map((item) => [item.id, item]));
  if (registry.size !== entries.length) {
    throw new Error("设置标识重复");
  }
  return {
    list(): SwitchView[] {
      return entries.map(({ read, apply: _apply, ...fields }) => ({ ...fields, enabled: read() }));
    },
    async change(id: unknown, enabled: unknown) {
      const option = typeof id === "string" && registry.get(id);
      if (!option || typeof enabled !== "boolean") {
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

  return { models, initial: initial && models.has(initial) ? initial : undefined };
}

/** 只投影型号和来源。自定义连接的请求地址、请求头和凭据都不作为设置项传入页面。 */
export function modelOptions(
  models: ReadonlyMap<ModelId, Model>,
  selected: ModelId | undefined,
): SettingsView["models"] {
  return Array.from(models, ([id, entry]) => ({
    id,
    name: entry.target.split(" · ", 1)[0]!,
    detail:
      id === "custom"
        ? "自定义配置"
        : id === "glm"
          ? "Claude Code · GLM Flash"
          : entry.textOnly
            ? "DeepSeek · 仅文字"
            : "DeepSeek · 文字与截图",
    selected: selected === id,
  }));
}

/** 只保留开关与预设标识，缺失、损坏或版本不兼容时回到默认设置。 */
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

  function save(model: ModelId | undefined, items: SwitchView[]) {
    const switches = Object.fromEntries(items.map((item) => [item.id, item.enabled]));
    const temp = path + "." + process.pid + ".tmp";
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(temp, JSON.stringify({ version: 1, model, switches }, null, 2) + "\n", "utf8");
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
