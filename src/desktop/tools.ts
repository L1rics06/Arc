import { Context, type Fiber } from "cordis";

import { ChatError } from "../chat/contracts";
import { isId, type SelectionTool, type ToolView } from "../contracts";

/** 只有宿主能构造附件地址。先检查 PNG 的签名、头部、尺寸和结束块，拒收路径或链接。 */
function attachment(bytes: Uint8Array) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 57 || bytes.length > 4 * 1024 * 1024) {
    throw new ChatError("截图数据无效或超过 4 MiB，请重新选择。");
  }
  const png = Buffer.from(bytes);
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (
    png.subarray(0, 16).toString("hex") !== "89504e470d0a1a0a0000000d49484452" ||
    png.subarray(-12).toString("hex") !== "0000000049454e44ae426082" ||
    !width ||
    !height ||
    width * height > 12_000_000
  ) {
    throw new ChatError("截图格式或尺寸无效，请重新选择。");
  }
  return "data:image/png;base64," + png.toString("base64");
}

/** 挂载前核对协议。新权限和输出类型必须先由宿主实现，不能靠插件自报获得。 */
function definition(tool: SelectionTool) {
  const spec = Object.freeze({ ...tool });
  if (
    !isId(spec.id) ||
    typeof spec.label !== "string" ||
    !spec.label.trim() ||
    spec.label.length > 16 ||
    spec.icon !== "crop" ||
    spec.apiVersion !== 1 ||
    !Number.isSafeInteger(spec.version) ||
    spec.version < 1 ||
    spec.trigger !== "user" ||
    spec.permission !== "screen.selection" ||
    spec.output !== "image/png" ||
    typeof spec.select !== "function"
  ) {
    throw new TypeError("不支持的桌面选区插件");
  }
  return spec;
}

/** 由 Cordis 托管工具注册和撤销，视图只能选择已挂载的工具。 */
export function createTools(changed: (tools: readonly ToolView[]) => void) {
  const root = new Context();
  const mounts = new Map<string, Fiber>();
  const active = new Map<string, { tool: SelectionTool; signal: AbortSignal }>();
  let closed = false;
  let pending: AbortSignal | undefined;

  function list() {
    return [...active.values()].map(({ tool }) => ({
      id: tool.id,
      label: tool.label,
      icon: tool.icon,
    }));
  }

  /** 只允许宿主装载受信定义，重复点击插件开关不会创建第二份实例。 */
  function enable(plugin: SelectionTool) {
    if (closed || mounts.has(plugin.id)) {
      return;
    }
    const tool = definition(plugin);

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
    if (!slot || closed || !mounts.has(id) || (pending && !pending.aborted)) {
      return;
    }

    const life = AbortSignal.any([slot.signal, signal]);
    life.throwIfAborted();
    pending = life;
    try {
      const image = await slot.tool.select(life);
      if (
        image !== undefined &&
        !life.aborted &&
        !closed &&
        active.get(id) === slot &&
        mounts.has(id)
      ) {
        return attachment(image);
      }
    } finally {
      if (pending === life) {
        pending = undefined;
      }
    }
  }

  async function close() {
    closed = true;
    mounts.clear();
    await root.fiber.dispose();
  }

  // 用户开关以挂载请求为准。只有 Cordis 激活后，list 才会把按钮交给输入框。
  function enabled(id: string) {
    return !closed && mounts.has(id);
  }

  return { list, enabled, enable, disable, run, close };
}
