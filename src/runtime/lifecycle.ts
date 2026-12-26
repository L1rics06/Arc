import type { Handler, Meeting, Plugin, Scope } from "../contracts";
import { snapshot } from "./drafts";

export class Timeout extends Error {}

export async function bounded<T>(work: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Timeout()), ms);
    })]);
  } finally { clearTimeout(timer); }
}

// 预检和正式挂载共用登记窗口。资源先登记再使用，关闭登记后禁止补挂。
export function registration(signal: AbortSignal) {
  const releases: Array<() => void | Promise<void>> = [];
  let handler: Handler | undefined;
  let open = true;

  function check() {
    if (!open || signal.aborted) throw Error("registration closed");
  }

  const scope: Scope = {
    signal,
    onMeeting(fn) {
      check();
      if (handler || typeof fn !== "function") throw Error("invalid handler");
      handler = fn;
    },
    onDispose(fn) {
      check();
      if (typeof fn !== "function") throw Error("invalid disposer");
      releases.push(fn);
    },
  };

  async function mount(activate: Plugin) {
    check();
    try { await activate(Object.freeze(scope)); }
    finally { open = false; }
    if (signal.aborted || !handler) throw Error("incomplete activation");
    return handler;
  }

  async function dispose(ms: number) {
    open = false;
    let clean = true;
    const deadline = performance.now() + ms;
    while (releases.length) {
      const release = releases.pop()!;
      try {
        await bounded(Promise.resolve().then(release), Math.max(0, deadline - performance.now()));
      } catch { clean = false; }
    }
    return clean;
  }

  return { mount, dispose };
}

export async function propose(handler: Handler, input: Meeting) {
  const output = await handler(input);
  const { title, startsAt } = snapshot({ ...input, title: output.title, startsAt: output.startsAt });
  if (startsAt !== input.startsAt) throw Error("unexpected reschedule");
  return { title, startsAt };
}
