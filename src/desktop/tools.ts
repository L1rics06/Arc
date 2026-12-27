import { Context, type Fiber } from "cordis";

import type { SelectionTool, ToolView } from "../contracts";

/** 由 Cordis 托管工具注册和撤销，视图只能选择已挂载的工具。 */
export function createTools(changed: (tools: readonly ToolView[]) => void) {
  const root = new Context();
  const mounts = new Map<string, Fiber>();
  const active = new Map<string, { tool: SelectionTool; signal: AbortSignal }>();
  let closed = false;

  function list() {
    return [...active.values()].map(({ tool }) => ({
      id: tool.id,
      label: tool.label,
      icon: tool.icon,
    }));
  }

  /** 只允许宿主装载受信定义，重复点击插件开关不会创建第二份实例。 */
  function enable(tool: SelectionTool) {
    if (closed || mounts.has(tool.id)) {
      return;
    }

    const fiber = root.inject([], (ctx) => {
      ctx.effect(() => {
        const slot = { tool, signal: ctx.fiber.signal };
        active.set(tool.id, slot);
        changed(list());
        return () => {
          if (active.get(tool.id) === slot) {
            active.delete(tool.id);
            changed(list());
          }
        };
      });
    });
    mounts.set(tool.id, fiber);
  }

  async function disable(id: string) {
    const fiber = mounts.get(id);
    if (fiber) {
      mounts.delete(id);
      await fiber.dispose();
    }
  }

  /** 工具被卸载或窗口关闭后，已经完成的旧选区也不得再回填。 */
  async function run(id: string, signal: AbortSignal) {
    const slot = active.get(id);
    if (!slot || closed || !mounts.has(id)) {
      return;
    }

    const life = AbortSignal.any([slot.signal, signal]);
    life.throwIfAborted();
    const image = await slot.tool.select(life);
    if (!life.aborted && !closed && active.get(id) === slot && mounts.has(id)) {
      return image;
    }
  }

  async function close() {
    closed = true;
    mounts.clear();
    await root.fiber.dispose();
  }

  return { list, enable, disable, run, close };
}
