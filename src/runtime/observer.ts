import { createHash } from "node:crypto";
import { Context, type Fiber } from "cordis";
import type { Model } from "../chat/contracts";
import type { Finding } from "../data/observations";

export type ObservationFrame = { image: string; invalidated?: AbortSignal };
type ObserverPorts = {
  /** 采一帧获准范围的画面，cover 是本轮需要遮住的 Arc 窗口句柄。 */
  capture(cover: readonly number[], signal: AbortSignal): Promise<ObservationFrame | undefined>;
  /** 只读检查获准范围是否仍然有效，不重新采图。 */
  verify(signal: AbortSignal): Promise<boolean>;
  analyze(model: Model, image: string, signal: AbortSignal): Promise<Finding | undefined>;
  save(finding: Finding, at: number): void;
  changed(): void;
  cover?(): readonly number[];
};

type Run = {
  minutes: number;
  model: Model;
  controller: AbortController;
  fiber?: Fiber;
  cancelTimer?: () => void;
  previous?: string;
  attempts: number;
  nextCheck?: number;
};

function schedule(callback: () => void, ms: number) {
  const timer = setTimeout(callback, ms);
  return () => clearTimeout(timer);
}

/** 仅接受宿主批准的一组周期和模型。每次启动拥有独立的 Cordis 作用域。 */
export function createObserver(ports: ObserverPorts, after = schedule) {
  const root = new Context();
  let current: Run | undefined;
  let closed = false;
  let note = "后台观察已关闭。";

  function status() {
    return {
      active: !!current,
      minutes: current?.minutes ?? 5,
      attempts: current?.attempts,
      nextCheck: current?.nextCheck,
      note,
    };
  }

  /** 先使在途请求失去写入资格，再停止采样、网络等待和下一次唤醒。 */
  function revoke(reason: string) {
    const run = current;
    if (!run) {
      return;
    }

    current = undefined;
    run.controller.abort();
    run.cancelTimer?.();
    void run.fiber?.dispose();
    note = reason;
    ports.changed();
  }

  function stop() {
    revoke("已停止观察。");
  }

  /** 每次采样独占临时订阅，桌面锁定或切换后本轮结果永久失效，下一轮重新采样。 */
  async function sample(run: Run, parent: AbortSignal) {
    const round = new AbortController();
    const signal = AbortSignal.any([parent, round.signal]);
    try {
      const windows = ports.cover?.() ?? [];
      const frame = await ports.capture(windows, signal);
      signal.throwIfAborted();

      // 采样脚本启动时只拿到当时的句柄。期间新开的设置或聊天窗口可能未遮挡。
      if (ports.cover?.().some((handle) => handle && !windows.includes(handle))) {
        return "Arc 窗口已变化，已跳过本次观察。";
      }
      if (!frame?.image) {
        return "桌面暂无可观察的画面。";
      }
      // 锁定后立即取消探测或网络等待，不能因解锁回到同一桌面而恢复这一帧。
      const valid = frame.invalidated ? AbortSignal.any([signal, frame.invalidated]) : signal;
      try {
        return await analyzeFrame(run, frame, valid);
      } catch (error) {
        if (frame.invalidated?.aborted) {
          return "桌面已锁定或切换，已丢弃本次观察。";
        }
        throw error;
      }
    } finally {
      round.abort();
    }
  }

  /** 只有桌面仍处于获准状态时才能发往模型。返回后须再次核对才能提交摘要。 */
  async function analyzeFrame(run: Run, frame: ObservationFrame, signal: AbortSignal) {
    signal.throwIfAborted();
    const { model } = run;

    const at = Date.now();
    const digest = createHash("sha256").update(frame.image).digest("hex");
    if (run.previous === digest) {
      return "画面没有变化，已跳过。";
    }

    const allowed = await ports.verify(signal);
    signal.throwIfAborted();
    if (!allowed || current !== run) {
      return "桌面已锁定或切换，未发送。";
    }

    // 发起分析后，即使断网或入库失败，也不能假设服务端没有收到图片而反复上传。
    run.attempts++;
    try {
      const finding = await ports.analyze(model, frame.image, signal);
      signal.throwIfAborted();
      const valid = await ports.verify(signal);
      signal.throwIfAborted();
      if (!valid || current !== run) {
        return "桌面已锁定或切换，分析结果已丢弃。";
      }

      if (finding) {
        ports.save(finding, at);
      }
      return finding ? "本次分析完成。" : "本次没有可记录的活动。";
    } catch {
      signal.throwIfAborted();
      return "分析或保存失败，画面变化后再试。";
    } finally {
      // 桌面锁定时丢弃本轮全部结果，包括指纹。回到桌面后独立采样。
      if (!signal.aborted && current === run) {
        run.previous = digest;
      }
    }
  }

  /** 一轮结束后才安排下一轮。超时停止当前实例，防止失联的任务和新一轮重叠。 */
  async function tick(run: Run, signal: AbortSignal) {
    if (signal.aborted || current !== run) {
      return;
    }

    run.nextCheck = undefined;
    run.cancelTimer = after(() => {
      if (current === run) {
        revoke("观察超时，已停止。");
      }
    }, 150_000);

    let result: string;
    try {
      result = await sample(run, signal);
    } catch {
      result = "本次观察失败，稍后按设定间隔重试。";
    }

    if (signal.aborted || current !== run) {
      return;
    }
    run.cancelTimer();
    const delay = run.minutes * 60_000;
    run.nextCheck = Date.now() + delay;
    run.cancelTimer = after(() => void tick(run, signal), delay);
    note = result;
    ports.changed();
  }

  /** 模型或授权变化时，旧实例的去重结果和任务一并失效。 */
  function start(minutes: number, model: Model) {
    if (
      closed ||
      ![1, 5, 15].includes(minutes) ||
      !model ||
      model.textOnly ||
      typeof model.generate !== "function"
    ) {
      throw new Error("不支持的观察间隔或模型。");
    }

    stop();
    const run: Run = { minutes, model, controller: new AbortController(), attempts: 0 };
    current = run;
    note = "正在检查桌面画面。";
    run.fiber = root.inject([], (ctx) => {
      ctx.effect(() => {
        const signal = AbortSignal.any([run.controller.signal, ctx.fiber.signal]);
        void tick(run, signal);
        return () => {
          run.cancelTimer?.();
          run.controller.abort();
        };
      });
    });
    ports.changed();
  }

  async function close() {
    closed = true;
    stop();
    await root.fiber.dispose();
  }

  return { status, start, stop, close };
}
