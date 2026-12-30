import { Context } from "cordis";
import { type DisplayPlugin, type DisplaySurface, isId } from "../contracts";
import { asciiScript } from "./panel";

type Subscriber = (active: DisplayPlugin) => void;

/** 只注册宿主打包的样式。切换时只替换一个样式节点，不重建编辑器和对话。 */
export function createDisplay(plugins: readonly DisplayPlugin[], preferred?: string) {
  const providers = new Map<string, DisplayPlugin>();
  for (const item of plugins) {
    if (item.apiVersion !== 1 || !isId(item.id) || providers.has(item.id) || !item.label.trim()) {
      throw new Error("无效的外观插件");
    }
    for (const sheet of [item.styles.panel, item.styles.settings, item.styles.dock]) {
      if (typeof sheet !== "string" || !sheet.trim()) {
        throw new Error("外观插件缺少样式");
      }
    }
    const { background, ink, bubble } = item.preview;
    if (![background, ink, bubble].every((color) => /^#[0-9a-f]{6}$/i.test(color))) {
      throw new Error("外观预览配色无效");
    }
    providers.set(
      item.id,
      Object.freeze({
        ...item,
        preview: Object.freeze({ background, ink, bubble }),
        styles: Object.freeze({ ...item.styles }),
      }),
    );
  }
  const initial = providers.get(preferred ?? "") ?? providers.values().next().value;
  if (!initial) {
    throw new Error("未注册外观插件");
  }

  const root = new Context();
  const listeners = new Set<Subscriber>();
  let active: DisplayPlugin = initial;
  let closed = false;
  let generation = 0;
  let apply: ((listener: Subscriber) => void) | undefined;

  /** 每次绑定拥有一个 Cordis 实例。新实例生效后旧实例的迟到回调不能再更新窗口。 */
  function mount(plugin: DisplayPlugin) {
    const version = ++generation;
    return root.inject([], (ctx) => {
      ctx.effect(() => {
        const render = (listener: Subscriber) => {
          if (!closed && version === generation && !ctx.fiber.signal.aborted) {
            listener(plugin);
          }
        };
        if (!closed && version === generation) {
          apply = render;
          for (const listener of listeners) {
            render(listener);
          }
        }

        // 卸载和新挂载可能交错，旧实例只能释放自己的窗口绑定。
        return () => {
          if (apply === render) {
            apply = undefined;
          }
        };
      });
    });
  }

  let current = mount(initial);
  return {
    id: () => active.id,
    label: () => active.label,
    list: () => [...providers.values()].map(({ id, label, preview }) => ({ id, label, preview })),
    async select(id: unknown) {
      const next = typeof id === "string" && providers.get(id);
      if (!next || closed) {
        return false;
      }
      if (next !== active) {
        const previous = current;
        active = next;
        current = mount(next);
        // 快速连点会在挂载完成前卸载实例。settle 允许正常处理已退出的实例。
        const mounted = current;
        const [result] = await Promise.all([mounted.settle(), previous.dispose()]);
        return !closed && mounted === current && result.state === "ACTIVE";
      }
      const mounted = current;
      const result = await mounted.settle();
      return !closed && mounted === current && result.state === "ACTIVE";
    },
    attach(surface: DisplaySurface, execute: (js: string) => void) {
      if (closed) {
        throw new Error("外观服务已关闭");
      }
      const render = (plugin: DisplayPlugin) => {
        const sheet = asciiScript(JSON.stringify(plugin.styles[surface]));
        execute('document.getElementById("arc-display").textContent=' + sheet);
      };
      listeners.add(render);
      apply?.(render);
      return () => listeners.delete(render);
    },
    async close() {
      closed = true;
      listeners.clear();
      await root.fiber.dispose();
    },
  };
}

export type DisplayService = ReturnType<typeof createDisplay>;
