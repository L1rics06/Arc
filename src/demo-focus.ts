import { Context } from "cordis";
import { focus } from "./plugins/focus";
import { type Provider, prepare } from "./runtime/capabilities";

/** 合成活动只在显式切换时通知订阅者，不接入真实进程或日历。 */
export function activity(id: string) {
  let running = false;
  const listeners = new Set<() => void>();
  const ref = { op: "watch", id, version: 1 } as const;
  const provider: Provider = {
    ...ref,
    effects: ["activity.read"],
    resources: [id],
    read: () => running,
    subscribe(notify) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };

  function set(value: boolean) {
    running = value;
    for (const notify of [...listeners]) {
      notify();
    }
  }

  return { ref, provider, set, listeners };
}

/** 静音条件按“任一成立”合并。释放时只删除本次调用的令牌，用户开关单独保存。 */
export function notifications() {
  const restrictions = new Set<symbol>();
  const preference = { quiet: false };
  const provider: Provider = {
    op: "constrain",
    id: "notifications.quiet",
    version: 1,
    effects: ["notifications.restrict"],
    resources: ["notifications.optional"],
    acquire() {
      const token = Symbol();
      restrictions.add(token);
      return () => {
        restrictions.delete(token);
      };
    },
  };

  return {
    preference,
    provider,
    count: () => restrictions.size,
    quiet: () => preference.quiet || restrictions.size > 0,
  };
}

/** 两个独立的 Cordis 插件复用同一个专注模式，卸载顺序与挂载顺序相同。 */
async function demo() {
  const root = new Context();
  const game = activity("game");
  const meeting = activity("meeting");
  const notices = notifications();

  function start(source: ReturnType<typeof activity>) {
    const plan = prepare(focus(source.ref), [source.provider, notices.provider]);
    console.log(JSON.stringify({ tree: plan.tree, contract: plan.contract }, null, 2));
    return root.inject([], async (ctx) => {
      const instance = plan.mount(ctx, null, {
        signal: ctx.fiber.signal,
        allows: (dependency) => [source.ref.id, notices.provider.id].includes(dependency.id),
      });
      await instance.result;
    });
  }

  function show(event: string) {
    console.log(event, "· 限制数", notices.count(), "·", notices.quiet() ? "静音" : "正常通知");
  }

  try {
    const gaming = start(game);
    const attending = start(meeting);
    await Promise.all([gaming, attending]);

    show("初始");
    game.set(true);
    show("开始游戏");
    meeting.set(true);
    show("同时开会");
    await gaming.dispose();
    show("停用游戏插件");
    notices.preference.quiet = true;
    meeting.set(false);
    show("手动静音后散会");
    await attending.dispose();
    notices.preference.quiet = false;
    show("手动开启通知");
  } finally {
    await root.fiber.dispose();
  }
}

if (import.meta.main) {
  await demo();
}
