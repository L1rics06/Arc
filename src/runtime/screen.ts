import { Context, type Fiber } from "cordis";
import type { ScreenPort } from "../chat/contracts";
import type { screenOnce } from "../plugins/screen-once";
import { attachment } from "./png";

/** 每次挂载只交付当代的受限入口。会话须先消费本次用户确认，才可调用该入口。 */
export function createScreenRuntime(onChange: (port: ScreenPort | undefined) => void) {
  const root = new Context();
  let mounted: Fiber | undefined;
  let current: ScreenPort | undefined;
  let generation = 0;
  let closed = false;

  /** 只接受随宿主发布的主屏读取契约，不允许用同一入口转授后台观察。 */
  function enable(plugin: ReturnType<typeof screenOnce>) {
    if (mounted || closed) {
      return;
    }

    const { id, version, permission, capture } = plugin;
    if (
      id !== "screen.once" ||
      version !== 1 ||
      permission !== "screen.primary.once" ||
      typeof capture !== "function"
    ) {
      throw new TypeError("不支持的单次截图插件");
    }

    const epoch = ++generation;
    mounted = root.inject([], (ctx) => {
      ctx.effect(() => {
        const signal = ctx.fiber.signal;
        // Cordis 要求每个副作用都交回释放函数，迟到的注入只能登记空操作，不能发布入口。
        if (closed || signal.aborted || epoch !== generation) {
          return () => {};
        }

        let busy = false;
        const port = Object.freeze<ScreenPort>({
          generation: epoch,
          signal,
          async capture(caller) {
            if (busy || closed || current !== port || epoch !== generation) {
              return;
            }
            const life = AbortSignal.any([signal, caller]);
            life.throwIfAborted();
            busy = true;
            try {
              const bytes = await capture(life);
              // 旧截图即使在重新启用后才返回，也不能填入新会话。
              if (bytes && !life.aborted && !closed && current === port && epoch === generation) {
                return attachment(bytes);
              }
            } finally {
              busy = false;
            }
          },
        });

        current = port;
        onChange(port);
        return () => {
          if (current === port) {
            current = undefined;
            onChange(undefined);
          }
        };
      });
    });
  }

  /** 同步作废旧代次，再等待 Cordis 通知在途采集取消。 */
  async function disable() {
    if (mounted) {
      generation++;
      const old = mounted;
      mounted = undefined;
      await old.dispose();
    }
  }

  async function close() {
    closed = true;
    mounted = undefined;
    await root.fiber.dispose();
  }

  return { enable, disable, close, enabled: () => !closed && !!mounted };
}
