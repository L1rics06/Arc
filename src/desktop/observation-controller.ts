import type { Model } from "../chat/contracts";
import { type Observation, openExistingObservations, openObservations } from "../data/observations";
import type { screenObserve } from "../plugins/observe";
import { createObserver } from "../runtime/observer";
import { captureDesktop, stillDesktop } from "./observe-source";

export interface ObservationView {
  enabled: boolean;
  active: boolean;
  minutes: number;
  attempts?: number;
  nextCheck?: number;
  note: string;
  target: string;
  available: boolean;
  items: Observation[];
  revision: number;
}

const defaults = {
  open: openObservations,
  openExisting: openExistingObservations,
  capture: captureDesktop,
  verify: stillDesktop,
};

type Ports = Partial<typeof defaults> &
  Pick<typeof defaults, "open" | "capture" | "verify"> & {
    /** 本轮需要遮住的 Arc 窗口句柄，由宿主按当前窗口给出。 */
    cover?(): readonly number[];
  };

/** 观察范围是主显示器桌面。记录只带这一个来源类别，不附带窗口、标题或进程名。 */
const desktop = "desktop";

/** 面板只能提交用户选择的周期和当前修订。模型对象、存储和采样进程均由宿主绑定。 */
export function createObservationController(changed: () => void, overrides: Partial<Ports> = {}) {
  const ports: Ports = { ...defaults, ...overrides };
  // 接管磁盘上已有库的前提是 open 指向那个库。替换了 open 的装配（例如测试里的内存库）没有磁盘库
  // 可接管，绝不能因此去读写默认路径上的真实记录。
  if (overrides.open) {
    ports.openExisting = overrides.openExisting;
  }
  let model: Model | undefined;
  let observer: ReturnType<typeof createObserver> | undefined;
  let store: ReturnType<typeof openObservations> | undefined;
  let revision = 0;
  let closed = false;
  let notice = "";
  let retry: ReturnType<typeof setTimeout> | undefined;
  const retention = {
    expired() {
      if (!closed) {
        changed();
      }
    },
  };

  /** 不启动观察，不读取摘要。已有库暂时不可用时稍后重试，不阻塞聊天。 */
  function resumeRetention() {
    if (closed || store) {
      return;
    }
    try {
      store = ports.openExisting?.(undefined, retention);
    } catch {
      retry = setTimeout(resumeRetention, 60_000);
      retry.unref();
    }
  }
  resumeRetention();

  /** 每次挂载分配独立的 Cordis 作用域，只有记忆页的新授权才能启动采样。 */
  function enable(plugin: typeof screenObserve) {
    if (closed || observer) {
      return;
    }
    const { id, version, permission, analyze } = plugin;
    if (
      id !== "screen.observe" ||
      version !== 1 ||
      permission !== "screen.primary.periodic" ||
      typeof analyze !== "function"
    ) {
      throw new TypeError("不支持的窥屏插件");
    }

    const instance = createObserver({
      capture: ports.capture,
      verify: ports.verify,
      analyze,
      cover: ports.cover,
      save(finding, at) {
        if (closed || observer !== instance || !store) {
          throw new Error("记忆库不可用");
        }
        store.add(desktop, finding, at);
      },
      changed() {
        if (!closed && observer === instance) {
          changed();
        }
      },
    });
    observer = instance;
    revision++;
    notice = "";
    changed();
  }

  /** 先作废旧授权并中止在途任务，再等待回收。历史记录和到期清理独立于插件。 */
  async function disable() {
    const previous = observer;
    if (!previous) {
      return;
    }
    observer = undefined;
    revision++;
    notice = "";
    const releasing = previous.close();
    if (!closed) {
      changed();
    }
    await releasing;
  }

  /** 只有记忆页读取摘要，读取失败不影响普通问答。 */
  function snapshot(includeItems = true): ObservationView {
    const status = observer?.status() ?? {
      active: false,
      minutes: 5,
      note: "请先在「插件开关」中启用窥屏。",
    };
    let items: Observation[] = [];
    let readable = !closed;
    if (includeItems && !closed) {
      try {
        store ??= ports.open(undefined, retention);
        items = store.list();
      } catch {
        readable = false;
      }
    }
    return {
      ...status,
      enabled: !!observer,
      items,
      revision,
      note: readable ? notice || status.note : "无法读取本机记忆，请检查存储后重试。",
      available: readable && !!observer && !!model && !model.textOnly,
      target: model?.target ?? "",
    };
  }

  /** 即使新连接显示相同的模型名称，旧授权也不能自动转移。 */
  function use(next: Model | undefined) {
    if (closed || model === next) {
      return;
    }
    revision++;
    model = next;
    notice = "";
    observer?.stop();
    changed();
  }

  /** 命令只能作用于用户刚看到的版本。消费修订后再申请启动或修改记忆。 */
  function command(value: unknown) {
    if (closed || !value || typeof value !== "object" || Array.isArray(value)) {
      return;
    }
    const input = value as Record<string, unknown>;
    if (input.kind !== "observation" || input.revision !== revision) {
      return;
    }
    const { op, id, minutes, target } = input;
    const keys = ["kind", "op", "revision"];
    if (op === "start") {
      keys.push("target", "minutes");
    } else if (op === "remove") {
      keys.push("id");
    } else if (op !== "stop" && op !== "clear") {
      return;
    }
    if (Object.keys(input).some((key) => !keys.includes(key))) {
      return;
    }

    // 停用后仍允许管理历史，但不能消费新的启动请求。
    const starting = op === "start" ? observer : undefined;
    if (op === "start" && !starting) {
      return;
    }
    revision++;
    notice = "";
    try {
      if (starting) {
        if (!model || model.textOnly || target !== model.target || starting.status().active) {
          notice = "模型或观察状态已变化，请重新核对。";
        } else if (typeof minutes !== "number" || ![1, 5, 15].includes(minutes)) {
          notice = "请选择观察间隔。";
        } else {
          store ??= ports.open(undefined, retention);
          starting.start(minutes, model);
        }
      } else {
        // 先撤销旧实例，避免删除期间在途的模型结果重新写回。
        observer?.stop();
        if (op === "clear") {
          store?.clear();
        } else if (
          op === "remove" &&
          typeof id === "number" &&
          Number.isSafeInteger(id) &&
          id > 0
        ) {
          store?.remove(id);
        }
      }
    } catch {
      observer?.stop();
      notice = "操作未完成，请检查本机记忆和模型设置。";
    }
    changed();
  }

  async function close() {
    if (closed) {
      return;
    }
    closed = true;
    clearTimeout(retry);
    revision++;
    try {
      await disable();
    } finally {
      store?.close();
      store = undefined;
    }
  }

  return {
    enable,
    disable,
    enabled: () => !!observer,
    use,
    command,
    snapshot,
    active: () => observer?.status().active ?? false,
    // 离开记忆页后原按钮失效，独立授权的观察仍可继续。
    invalidateView() {
      revision++;
    },
    close,
  };
}
