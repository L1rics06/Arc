import type { SelectionTool } from "../contracts";
import { screenObserve } from "../plugins/observe";
import type { screenOnce } from "../plugins/screen-once";
import type { createScreenRuntime } from "../runtime/screen";
import type { DisplayService } from "./display";
import type { createObservationController } from "./observation-controller";
import type { Preferences, Setting, SwitchView } from "./settings";
import type { createTools } from "./tools";

type OptionalPlugin = Pick<SwitchView, "id" | "icon" | "label" | "hint"> & {
  defaultEnabled: boolean;
  enabled(): boolean;
  enable(): void;
  disable(): Promise<void>;
};

/** 可选插件的启动恢复和手动开关共用同一组挂载入口。外观由显示服务保证始终有一个绑定。 */
export function pluginSettings(
  tools: ReturnType<typeof createTools>,
  snip: SelectionTool,
  screen: ReturnType<typeof createScreenRuntime>,
  once: ReturnType<typeof screenOnce>,
  observation: ReturnType<typeof createObservationController>,
  display: DisplayService,
) {
  const optional: OptionalPlugin[] = [
    {
      id: snip.id,
      icon: "crop",
      label: "截图与标注",
      hint: "用快捷键截图提问，或点输入框左下角的「＋」框选和标注。",
      defaultEnabled: true,
      enabled: () => tools.enabled(snip.id),
      enable: () => tools.enable(snip),
      disable: () => tools.disable(snip.id),
    },
    {
      id: once.id,
      icon: "screen",
      label: "单次看屏",
      hint: "Arc 需要看屏时会先询问。只截取一次主屏，发送前可预览。",
      defaultEnabled: true,
      enabled: screen.enabled,
      enable: () => screen.enable(once),
      disable: screen.disable,
    },
    {
      id: screenObserve.id,
      icon: "eye",
      label: "窥屏（后台观察）",
      get hint() {
        return observation.active()
          ? "正在定时观察主屏。关闭即停止，已有记录仍可在「记忆」中管理。"
          : "需在「记忆」中同意才会定时观察主屏。关闭即停止。";
      },
      defaultEnabled: false,
      enabled: observation.enabled,
      enable: () => observation.enable(screenObserve),
      disable: observation.disable,
    },
  ];

  const entries: Setting[] = optional.map((plugin) => ({
    id: plugin.id,
    group: "plugins",
    icon: plugin.icon,
    label: plugin.label,
    get hint() {
      return plugin.hint;
    },
    read: plugin.enabled,
    apply: (enabled) => (enabled ? plugin.enable() : plugin.disable()),
  }));
  entries.push({
    id: "display",
    group: "plugins",
    icon: "appearance",
    required: true,
    get label() {
      return "外观 · " + display.label();
    },
    hint: "必须保留一种外观。可在「外观」中切换。",
  });

  return {
    entries,
    /** 仅在启动时恢复插件可用性，不恢复上次运行的观察授权。 */
    restore(saved: Preferences["switches"]) {
      for (const plugin of optional) {
        if (saved[plugin.id] ?? plugin.defaultEnabled) {
          plugin.enable();
        }
      }
    },
  };
}
