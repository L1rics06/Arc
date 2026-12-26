import type { Handler, Meeting, Plugin, Scope } from "../contracts";
import { snapshot } from "./drafts";

export class Timeout extends Error {}

/** 限制等待时间。超时后底层操作仍可能继续，调用方负责阻止迟到写入。 */
export async function bounded<T>(work: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Timeout()), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** 为预检和正式任务创建相同的插件接口，每个实例单独管理资源。 */
export function registration(signal: AbortSignal) {
  const releases: Array<() => void | Promise<void>> = [];
  let handler: Handler | undefined;
  let open = true;

  function check() {
    if (!open || signal.aborted) {
      throw Error("registration closed");
    }
  }

  const scope: Scope = {
    signal,

    onMeeting(fn) {
      check();
      if (handler || typeof fn !== "function") {
        throw Error("invalid handler");
      }

      handler = fn;
    },

    onDispose(fn) {
      check();
      if (typeof fn !== "function") {
        throw Error("invalid disposer");
      }

      releases.push(fn);
    },
  };

  /** 只在激活期间接受登记，初始化失败也要关闭登记窗口。 */
  async function mount(activate: Plugin) {
    check();

    try {
      await activate(Object.freeze(scope));
    } finally {
      open = false;
    }

    if (signal.aborted || !handler) {
      throw Error("incomplete activation");
    }

    return handler;
  }

  /** 按登记的逆序逐项清理，所有动作共用截止时间，单项失败仍继续释放其余资源。 */
  async function dispose(ms: number) {
    open = false;
    let clean = true;
    const deadline = performance.now() + ms;

    while (releases.length) {
      const release = releases.pop()!;
      try {
        await bounded(Promise.resolve().then(release), Math.max(0, deadline - performance.now()));
      } catch {
        clean = false;
      }
    }

    return clean;
  }

  return { mount, dispose };
}

/** 仅采纳允许的草稿字段。会议时间由来源决定，插件不能擅自改期。 */
export async function propose(handler: Handler, input: Meeting) {
  const output = await handler(input);
  const { title, startsAt } = snapshot({
    ...input,
    title: output.title,
    startsAt: output.startsAt,
  });

  if (startsAt !== input.startsAt) {
    throw Error("unexpected reschedule");
  }

  return { title, startsAt };
}
