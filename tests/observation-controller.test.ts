import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Model } from "../src/chat/contracts";
import { type Finding, openObservations } from "../src/data/observations";
import {
  createObservationController,
  type ObservationView,
} from "../src/desktop/observation-controller";
import { screenObserve } from "../src/plugins/observe";

type Store = ReturnType<typeof openObservations>;
type Ports = NonNullable<Parameters<typeof createObservationController>[1]>;

/** 合成一条能通过存储校验的发现内容，与 observer 测试保持一致。 */
const finding: Finding = { category: "摄影", topic: "风景", summary: "比较焦距" };

/** 构造可启动观察的视觉模型；target 相同的不同对象仍视为不同授权。 */
function makeModel(target = "fixture-model"): Model {
  return {
    target,
    async *generate() {
      yield "合成模型";
    },
  };
}

/** 以当前修订与给定载荷拼出一条观察命令，与面板下发的形状一致；载荷允许非法值用于拒绝路径。 */
function observationCommand(
  view: ObservationView,
  payload: { op: "start" | "stop" | "remove" | "clear" } & Record<string, unknown>,
) {
  return { kind: "observation", revision: view.revision, ...payload };
}

/**
 * 用内存库、假桌面采样与合成分析装配控制器，不触碰真实屏幕、模型和网络。
 * open / capture / analyze / cover 可逐项替换，替换后各项计数仍然有效。
 */
function fixture(
  options: {
    open?: (raw: Store) => Store;
    capture?: NonNullable<Ports["capture"]>;
    analyze?: typeof screenObserve.analyze;
    cover?: () => readonly number[];
  } = {},
) {
  let changes = 0;
  let captures = 0;
  let analyses = 0;
  const covers: number[][] = [];
  const store = openObservations(":memory:");
  const open = options.open ?? ((raw: Store) => raw);

  const controller = createObservationController(
    () => {
      changes++;
    },
    {
      open: () => open(store),
      async capture(cover, signal) {
        captures++;
        covers.push([...cover]);
        if (options.capture) {
          return options.capture(cover, signal);
        }
        return { image: "synthetic-image" };
      },
      async verify() {
        return true;
      },
      cover: options.cover,
    },
  );
  const plugin = {
    ...screenObserve,
    async analyze(...args: Parameters<typeof screenObserve.analyze>) {
      analyses++;
      return options.analyze ? options.analyze(...args) : finding;
    },
  };
  controller.enable(plugin);

  return {
    plugin,
    controller,
    store,
    covers,
    changed: () => changes,
    captures: () => captures,
    analyses: () => analyses,
  };
}

/** 等待一轮采样（捕获 → 核验 → 分析 → 入库）在微任务与注入事件里全部落地。 */
async function settle() {
  await Bun.sleep(0);
  await Bun.sleep(0);
}

describe("后台观察控制器", () => {
  it("启动接管已有库的清理，到期主动刷新记忆页且不采集画面", async () => {
    let time = Date.now();
    let wake: (() => void) | undefined;
    let changes = 0;
    let captures = 0;
    let reads = 0;
    const controller = createObservationController(
      () => {
        changes++;
      },
      {
        openExisting(_file, retention) {
          const store = openObservations(":memory:", {
            ...retention,
            now: () => time,
            after(callback) {
              wake = callback;
              return () => {
                wake = undefined;
              };
            },
          });
          store.add("demo", finding, time - 30 * 24 * 60 * 60 * 1000 + 100);
          return {
            ...store,
            list() {
              reads++;
              return store.list();
            },
          };
        },
        open() {
          throw new Error("不应另建库");
        },
        async capture() {
          captures++;
          return undefined;
        },
        async verify() {
          return false;
        },
      },
    );

    try {
      expect(reads).toBe(0);
      expect(controller.snapshot().items).toHaveLength(1);
      expect(changes).toBe(0);

      time += 100;
      wake?.();
      expect(changes).toBe(1);
      expect(controller.snapshot().items).toEqual([]);
      expect(captures).toBe(0);
      expect(controller.active()).toBe(false);
    } finally {
      await controller.close();
    }
  });

  it("初始快照：未激活、未绑定模型时不可用、修订为数字", async () => {
    const h = fixture();
    try {
      // 操作：控制器刚创建、尚未绑定模型时读取快照。
      const view = h.controller.snapshot();

      // 断言：处于关闭状态且不可用，修订是可比较的数字。
      expect(view.active).toBe(false);
      expect(view.available).toBe(false);
      expect(typeof view.revision).toBe("number");
      expect(view.items).toEqual([]);
      expect(view.minutes).toBe(5);
    } finally {
      await h.controller.close();
    }
  });

  it("启动后立即采样一次桌面并入库，记录来源为桌面，遮罩句柄随每轮传给采样", async () => {
    const h = fixture({ cover: () => [4660, 21984] });
    try {
      // 准备：绑定模型并取当前修订。
      const model = makeModel("test-model");
      h.controller.use(model);
      const view = h.controller.snapshot();

      // 操作：提交修订与目标都匹配的启动命令。
      h.controller.command(
        observationCommand(view, { op: "start", target: model.target, minutes: 5 }),
      );
      await settle();

      // 断言：恰好采样一轮并入库，界面收到通知，宿主给的窗口句柄原样到达采样端口。
      expect(h.changed()).toBeGreaterThan(0);
      expect(h.captures()).toBe(1);
      expect(h.analyses()).toBe(1);
      expect(h.covers).toEqual([[4660, 21984]]);
      const active = h.controller.snapshot();
      expect(active.active).toBe(true);
      expect(active.minutes).toBe(5);
      expect(active.items.map((item) => item.app)).toEqual(["desktop"]);
      expect(active.items[0]!.topic).toBe("风景");
    } finally {
      await h.controller.close();
    }
  });

  it("旧修订、未知键与无法识别的操作都被忽略且不消耗修订", async () => {
    const h = fixture();
    try {
      // 准备：绑定模型，先用非法间隔制造一条提示，核对它不被旧命令改写。
      const model = makeModel();
      h.controller.use(model);
      const entry = h.controller.snapshot();
      h.controller.command(
        observationCommand(entry, { op: "start", target: model.target, minutes: 30 }),
      );
      const before = h.controller.snapshot();
      expect(before.note).toBe("请选择观察间隔。");

      // 操作：依次提交旧修订、带未知键（包括已废弃的应用名）与无法识别 op 的命令。
      h.controller.command({
        kind: "observation",
        revision: before.revision - 1,
        op: "stop",
      });
      h.controller.command({
        kind: "observation",
        revision: before.revision,
        op: "stop",
        extra: true,
      });
      h.controller.command(
        observationCommand(before, { op: "start", target: model.target, minutes: 5, app: "demo" }),
      );
      h.controller.command({ kind: "observation", revision: before.revision, op: "pause" });

      // 断言：状态、提示与修订全部保持不变，也未曾启动采样。
      const after = h.controller.snapshot();
      expect(after.note).toBe(before.note);
      expect(after.revision).toBe(before.revision);
      expect(after.active).toBe(false);
      expect(h.captures()).toBe(0);

      // 对照：当前修订的合法命令仍然生效，说明被拒命令没有消耗修订。
      h.controller.command(observationCommand(after, { op: "stop" }));
      expect(h.controller.snapshot().revision).toBe(after.revision + 1);
    } finally {
      await h.controller.close();
    }
  });

  it("非法间隔、目标或纯文字模型不启动并给出提示", async () => {
    const h = fixture();
    try {
      // 准备：绑定视觉模型。
      const model = makeModel("m1");
      h.controller.use(model);

      // 操作与断言：间隔只接受 1、5、15，其余数值与类型一律拒绝。
      for (const minutes of [0, 3, 30, "5", undefined]) {
        const view = h.controller.snapshot();
        h.controller.command(
          observationCommand(view, { op: "start", target: model.target, minutes }),
        );
        const after = h.controller.snapshot();
        expect(after.active).toBe(false);
        expect(after.note).toBe("请选择观察间隔。");
        expect(after.items).toEqual([]);
      }

      // 目标与当前模型不符时不启动。
      const mismatch = h.controller.snapshot();
      h.controller.command(
        observationCommand(mismatch, { op: "start", target: "other-model", minutes: 5 }),
      );
      const rejected = h.controller.snapshot();
      expect(rejected.active).toBe(false);
      expect(rejected.note).toBe("模型或观察状态已变化，请重新核对。");

      // 纯文字模型即使目标一致也不可用、不启动。
      h.controller.use({ ...makeModel("m1"), textOnly: true });
      const textOnly = h.controller.snapshot();
      expect(textOnly.available).toBe(false);
      h.controller.command(observationCommand(textOnly, { op: "start", target: "m1", minutes: 5 }));
      const declined = h.controller.snapshot();
      expect(declined.active).toBe(false);
      expect(declined.note).toBe("模型或观察状态已变化，请重新核对。");

      // 全程没有触碰采样端口。
      expect(h.captures()).toBe(0);
      expect(h.analyses()).toBe(0);
    } finally {
      await h.controller.close();
    }
  });

  it("删除与清空先停止观察再移除记录", async () => {
    const h = fixture();
    try {
      // 准备：启动一次并等到首条记录入库。
      const model = makeModel();
      h.controller.use(model);
      const first = h.controller.snapshot();
      h.controller.command(
        observationCommand(first, { op: "start", target: model.target, minutes: 5 }),
      );
      await settle();
      const running = h.controller.snapshot();
      expect(running.items).toHaveLength(1);

      // 操作：在观察进行中下发删除命令。
      h.controller.command(observationCommand(running, { op: "remove", id: running.items[0]!.id }));

      // 断言：观察先停止，记录同时被移除。
      const removed = h.controller.snapshot();
      expect(removed.active).toBe(false);
      expect(removed.items).toEqual([]);

      // 再次启动入库后清空，同样先停止再删光。
      const again = h.controller.snapshot();
      h.controller.command(
        observationCommand(again, { op: "start", target: model.target, minutes: 1 }),
      );
      await settle();
      expect(h.controller.snapshot().items).toHaveLength(1);
      const before = h.controller.snapshot();
      h.controller.command(observationCommand(before, { op: "clear" }));
      const cleared = h.controller.snapshot();
      expect(cleared.active).toBe(false);
      expect(cleared.items).toEqual([]);
    } finally {
      await h.controller.close();
    }
  });

  it("停止后迟到的分析结果不写回记忆库", async () => {
    // 准备：让首轮分析挂起，期间下发停止命令。
    const gate = Promise.withResolvers<Finding>();
    const h = fixture({ analyze: () => gate.promise });
    try {
      const model = makeModel();
      h.controller.use(model);
      const view = h.controller.snapshot();
      h.controller.command(
        observationCommand(view, { op: "start", target: model.target, minutes: 5 }),
      );
      await settle();
      expect(h.controller.snapshot().active).toBe(true);
      expect(h.analyses()).toBe(1);

      // 操作：停止观察后再放行挂起的分析结果。
      const running = h.controller.snapshot();
      h.controller.command(observationCommand(running, { op: "stop" }));
      expect(h.controller.snapshot().note).toBe("已停止观察。");
      gate.resolve(finding);
      await settle();

      // 断言：迟到的结果没有写回，提示也停留在停止状态。
      const after = h.controller.snapshot();
      expect(after.items).toEqual([]);
      expect(after.note).toBe("已停止观察。");
    } finally {
      await h.controller.close();
    }
  });

  it("卸载立即撤销在途分析，快速重挂不继承授权，停用时仍能管理旧记录", async () => {
    const gate = Promise.withResolvers<Finding>();
    let pending: AbortSignal | undefined;
    const h = fixture({
      analyze: async (_model, _image, signal) => {
        pending = signal;
        return gate.promise;
      },
    });
    const { controller, plugin } = h;
    const model = makeModel();
    const start = { op: "start", target: model.target, minutes: 1 } as const;
    try {
      // 不同摘要避免相邻去重掩盖迟到写入。
      h.store.add("desktop", { ...finding, summary: "查看构图" }, Date.now());
      controller.use(model);
      controller.command(observationCommand(controller.snapshot(), start));
      await settle();
      expect(h.analyses()).toBe(1);
      const running = controller.snapshot();

      const releasing = controller.disable();
      expect(pending?.aborted).toBe(true);
      const off = controller.snapshot();
      expect(off).toMatchObject({ enabled: false, active: false, available: false });
      controller.command(observationCommand(off, start));
      expect(controller.active()).toBe(false);

      controller.enable(plugin);
      controller.enable(plugin);
      await releasing;
      controller.command(observationCommand(running, start));
      controller.command(observationCommand(off, start));
      gate.resolve(finding);
      await settle();

      const ready = controller.snapshot();
      expect(ready).toMatchObject({ enabled: true, active: false, available: true });
      expect(ready.items).toHaveLength(1);
      expect(h.captures()).toBe(1);

      controller.command(observationCommand(ready, start));
      await settle();
      expect(h.captures()).toBe(2);
      await controller.disable();
      await controller.disable();
      const history = controller.snapshot();
      expect(history.items).toHaveLength(2);
      controller.command(observationCommand(history, { op: "remove", id: history.items[0]!.id }));
      expect(controller.snapshot().items).toHaveLength(1);
      controller.command(observationCommand(controller.snapshot(), { op: "clear" }));
      expect(controller.snapshot().items).toBeEmpty();
    } finally {
      gate.resolve(finding);
      await controller.close();
    }
  });

  it("拒绝错误的窥屏插件契约，宿主退出后不可重新挂载", async () => {
    const { controller, plugin } = fixture();
    try {
      controller.snapshot();
      await controller.disable();
      const invalid = { ...plugin, permission: "screen.primary.once" } as unknown as typeof plugin;
      expect(() => controller.enable(invalid)).toThrow();
      expect(controller.enabled()).toBe(false);
    } finally {
      await controller.close();
    }
    controller.enable(plugin);
    expect(controller.enabled()).toBe(false);
  });

  it("批准后立即停用，迟到的 Cordis 回调不能开始采样", async () => {
    const h = fixture();
    try {
      const model = makeModel();
      h.controller.use(model);
      const view = h.controller.snapshot();
      h.controller.command(
        observationCommand(view, { op: "start", target: model.target, minutes: 1 }),
      );
      await h.controller.disable();
      await settle();

      expect(h.captures()).toBe(0);
      expect(h.analyses()).toBe(0);
      expect(h.controller.active()).toBe(false);
    } finally {
      await h.controller.close();
    }
  });

  it("换模型撤销旧授权，目标相同也不延续", async () => {
    const h = fixture();
    try {
      // 准备：用第一个模型启动观察。
      const first = makeModel("same-target");
      h.controller.use(first);
      const view = h.controller.snapshot();
      h.controller.command(
        observationCommand(view, { op: "start", target: first.target, minutes: 5 }),
      );
      await settle();
      expect(h.controller.snapshot().active).toBe(true);

      // 操作：换成目标名相同的新模型对象，记下换模型前的修订。
      const stale = h.controller.snapshot();
      const next = makeModel("same-target");
      h.controller.use(next);

      // 断言：旧观察立即停止、修订前进，旧修订的启动命令失效。
      const switched = h.controller.snapshot();
      expect(switched.active).toBe(false);
      expect(switched.revision).toBe(stale.revision + 1);
      h.controller.command(
        observationCommand(stale, { op: "start", target: next.target, minutes: 5 }),
      );
      expect(h.controller.snapshot().active).toBe(false);
      expect(h.captures()).toBe(1);

      // 对照：新模型需要以新修订重新授权才能继续。
      const fresh = h.controller.snapshot();
      h.controller.command(
        observationCommand(fresh, { op: "start", target: next.target, minutes: 5 }),
      );
      await settle();
      expect(h.controller.snapshot().active).toBe(true);
      expect(h.captures()).toBe(2);
    } finally {
      await h.controller.close();
    }
  });

  it("存储读取失败时快照降级，恢复后仍可启动", async () => {
    // 准备：首次读取存储抛错，随后恢复。
    let broken = true;
    const h = fixture({
      open: (raw) => {
        if (broken) {
          throw new Error("合成读取失败");
        }
        return raw;
      },
    });
    try {
      const model = makeModel();
      h.controller.use(model);

      // 操作：在存储不可用时读取快照。
      let view: ObservationView | undefined;
      expect(() => {
        view = h.controller.snapshot();
      }).not.toThrow();

      // 断言：提示明确、能力不可用且没有任何记录。
      expect(view!.note).toBe("无法读取本机记忆，请检查存储后重试。");
      expect(view!.available).toBe(false);
      expect(view!.items).toEqual([]);

      // 恢复后：仍能走完整启动流程并入库。
      broken = false;
      const ready = h.controller.snapshot();
      h.controller.command(
        observationCommand(ready, { op: "start", target: model.target, minutes: 1 }),
      );
      await settle();
      const after = h.controller.snapshot();
      expect(after.active).toBe(true);
      expect(after.available).toBe(true);
      expect(after.items).toHaveLength(1);
    } finally {
      await h.controller.close();
    }
  });

  it("托盘停止命令有效，离开记忆页后旧修订失效", async () => {
    const h = fixture();
    try {
      // 准备：启动观察。
      const model = makeModel();
      h.controller.use(model);
      const view = h.controller.snapshot();
      h.controller.command(
        observationCommand(view, { op: "start", target: model.target, minutes: 5 }),
      );
      await settle();

      // 操作：托盘形状的最小停止命令，不含多余键。
      const running = h.controller.snapshot();
      h.controller.command(observationCommand(running, { op: "stop" }));
      expect(h.controller.snapshot().active).toBe(false);

      // 再次启动，然后模拟离开记忆页使页面持有的旧修订失效。
      const again = h.controller.snapshot();
      h.controller.command(
        observationCommand(again, { op: "start", target: model.target, minutes: 1 }),
      );
      await settle();
      const page = h.controller.snapshot();
      h.controller.invalidateView();
      h.controller.command(observationCommand(page, { op: "stop" }));

      // 断言：旧修订的停止被忽略，观察继续；当前修订仍可正常停止。
      expect(h.controller.snapshot().active).toBe(true);
      const fresh = h.controller.snapshot();
      h.controller.command(observationCommand(fresh, { op: "stop" }));
      expect(h.controller.snapshot().active).toBe(false);
    } finally {
      await h.controller.close();
    }
  });

  it("关闭后命令与通知失效、库被释放，重复关闭安全", async () => {
    // 准备：包装 open 以统计库关闭次数。
    let closes = 0;
    const h = fixture({
      open: (raw) => ({
        ...raw,
        close() {
          closes++;
          raw.close();
        },
      }),
    });
    try {
      const model = makeModel();
      h.controller.use(model);
      h.controller.snapshot(); // 先打开一次库，供关闭时释放。

      // 操作：关闭控制器，再尝试各类命令与重复关闭。
      await h.controller.close();
      const changesBefore = h.changed();
      const view = h.controller.snapshot();
      h.controller.command(observationCommand(view, { op: "stop" }));
      h.controller.command(
        observationCommand(view, { op: "start", target: model.target, minutes: 5 }),
      );
      await expect(h.controller.close()).resolves.toBeUndefined();

      // 断言：命令被忽略、不再通知界面、库恰好关闭一次且句柄已失效。
      expect(h.changed()).toBe(changesBefore);
      expect(h.captures()).toBe(0);
      expect(closes).toBe(1);
      expect(() => h.store.list()).toThrow();
    } finally {
      await h.controller.close();
    }
  });

  it("敏感画面与无可观察画面都不产生记录", async () => {
    // 场景一：分析判定画面敏感或无活动，返回 undefined。
    const quiet = fixture({ analyze: async () => undefined });
    try {
      const model = makeModel();
      quiet.controller.use(model);
      const view = quiet.controller.snapshot();
      quiet.controller.command(
        observationCommand(view, { op: "start", target: model.target, minutes: 5 }),
      );
      await settle();

      // 断言：观察继续但没有记录，提示说明本轮无可记录活动。
      const after = quiet.controller.snapshot();
      expect(after.active).toBe(true);
      expect(after.items).toEqual([]);
      expect(after.note).toBe("本次没有可记录的活动。");
    } finally {
      await quiet.controller.close();
    }

    // 场景二：桌面被锁定或画面空白，捕获返回 undefined，不应调用分析。
    const away = fixture({ capture: async () => undefined });
    try {
      const model = makeModel();
      away.controller.use(model);
      const view = away.controller.snapshot();
      away.controller.command(
        observationCommand(view, { op: "start", target: model.target, minutes: 5 }),
      );
      await settle();

      // 断言：分析从未发生，也没有记录。
      expect(away.analyses()).toBe(0);
      const after = away.controller.snapshot();
      expect(after.active).toBe(true);
      expect(after.items).toEqual([]);
      expect(after.note).toBe("桌面暂无可观察的画面。");
    } finally {
      await away.controller.close();
    }
  });

  it("保存失败不产生未捕获异常，按现状继续观察并提示", async () => {
    // 准备：存储写入始终抛错。
    const h = fixture({
      open: (raw) => ({
        ...raw,
        add() {
          throw new Error("合成写入失败");
        },
      }),
    });
    try {
      const model = makeModel();
      h.controller.use(model);
      const view = h.controller.snapshot();
      h.controller.command(
        observationCommand(view, { op: "start", target: model.target, minutes: 5 }),
      );
      await settle();

      // 断言：按当前实现，保存失败转化为提示并继续按间隔重试，而不是崩溃或停止。
      const after = h.controller.snapshot();
      expect(after.active).toBe(true);
      expect(after.note).toContain("失败");
      expect(after.items).toEqual([]);
    } finally {
      await h.controller.close();
    }
  });

  it("替换了 open 的装配只用自己的库，不会接管默认路径上的真实记录", async () => {
    // 准备：在临时目录放一个“真实”库并写入一条记录，让默认路径指向它。
    const dir = mkdtempSync(join(tmpdir(), "arc-observe-"));
    const previous = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = dir;
    const file = join(dir, "Arc", "observations.sqlite");
    const real = openObservations(file);
    real.add("demo", finding, Date.now());
    real.close();

    try {
      const h = fixture();
      try {
        // 操作：用内存库装配走完启动与清空。
        const model = makeModel();
        h.controller.use(model);
        const view = h.controller.snapshot();
        h.controller.command(
          observationCommand(view, { op: "start", target: model.target, minutes: 5 }),
        );
        await settle();
        h.controller.command(observationCommand(h.controller.snapshot(), { op: "clear" }));

        // 断言：控制器只看到并清空了自己的内存库。
        expect(h.controller.snapshot().items).toEqual([]);
      } finally {
        await h.controller.close();
      }

      // 磁盘上那条记录原样保留，没有被读取、改写或删除。
      const disk = openObservations(file);
      try {
        expect(disk.list().map((item) => item.app)).toEqual(["demo"]);
      } finally {
        disk.close();
      }
    } finally {
      if (previous === undefined) {
        delete process.env.LOCALAPPDATA;
      } else {
        process.env.LOCALAPPDATA = previous;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
