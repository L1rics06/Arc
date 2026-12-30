import { expect, test } from "bun:test";
import type { Model } from "../src/chat/contracts";
import { createObserver } from "../src/runtime/observer";

const model: Model = {
  target: "fixture",
  async *generate() {
    yield "合成模型";
  },
};
const finding = { category: "摄影", topic: "风景", summary: "比较焦距" };

/** 用可控的时钟和假桌面采样走查授权，不调用桌面、存储或真实模型。 */
function fixture(overrides: Partial<Parameters<typeof createObserver>[0]> = {}) {
  const timers = new Map<number, () => void>();
  const writes: string[] = [];
  const covers: number[][] = [];
  let requests = 0;
  const observer = createObserver(
    {
      async capture(cover) {
        covers.push([...cover]);
        return { image: "synthetic" };
      },
      async verify() {
        return true;
      },
      async analyze() {
        requests++;
        return finding;
      },
      save(value) {
        writes.push(value.topic);
      },
      changed() {},
      ...overrides,
    },
    (callback, ms) => {
      timers.set(ms, callback);
      return () => {
        if (timers.get(ms) === callback) {
          timers.delete(ms);
        }
      };
    },
  );

  function fire(ms: number) {
    const callback = timers.get(ms);
    expect(callback).toBeDefined();
    timers.delete(ms);
    callback?.();
  }
  return { observer, writes, covers, timers, fire, requests: () => requests };
}

test("启动后立即检查一次，停止、重启与关闭会作废等待中的回调", async () => {
  const { observer, timers, fire, requests } = fixture();
  try {
    expect(observer.status().note).toBe("后台观察已关闭。");
    observer.start(1, model);
    await Bun.sleep(0);
    expect(observer.status().note).toBe("本次分析完成。");
    expect(observer.status().active).toBe(true);
    expect(observer.status().minutes).toBe(1);

    // 下一轮的唤醒在停止后不再触发。
    const late = timers.get(60_000);
    observer.stop();
    expect(observer.status().active).toBe(false);
    expect(observer.status().note).toBe("已停止观察。");
    expect(timers.size).toBe(0);

    // 重启后立即再检查一次；旧实例迟到的唤醒不能多发出一次分析，同一帧也不会重发。
    observer.start(1, model);
    late?.();
    await Bun.sleep(0);
    expect(requests()).toBe(2);
    expect(observer.status().attempts).toBe(1);
    fire(60_000);
    await Bun.sleep(0);
    expect(requests()).toBe(2);
    expect(observer.status().note).toBe("画面没有变化，已跳过。");
    expect([...timers.keys()]).toEqual([60_000]);

    observer.start(1, model);
    await observer.close();
    expect(timers.size).toBe(0);
  } finally {
    await observer.close();
  }
});

test("桌面在采样后锁定或切换，已失效的截图不能写入，下一轮独立采样", async () => {
  const events = new AbortController();
  const pending = Promise.withResolvers<typeof finding>();
  const rounds: AbortSignal[] = [];
  const analyses: AbortSignal[] = [];
  const { observer, writes, fire } = fixture({
    async capture(_cover, signal) {
      rounds.push(signal);
      return {
        image: "synthetic",
        invalidated: rounds.length === 1 ? events.signal : new AbortController().signal,
      };
    },
    async analyze(_model, _image, signal) {
      analyses.push(signal);
      return pending.promise;
    },
  });
  try {
    observer.start(1, model);
    await Bun.sleep(0);
    expect(analyses[0]?.aborted).toBe(false);

    // 两个时间点的桌面检查都返回 true，只有事件能证明中途锁定过。
    events.abort();
    expect(analyses[0]?.aborted).toBe(true);
    pending.resolve(finding);
    await Bun.sleep(0);
    expect(writes).toHaveLength(0);
    expect(observer.status().note).toContain("丢弃");
    expect(rounds[0]?.aborted).toBe(true);

    fire(60_000);
    await Bun.sleep(0);
    expect(writes).toEqual(["风景"]);
    expect(rounds[1]?.aborted).toBe(true);

    fire(60_000);
    await Bun.sleep(0);
    expect(rounds[2]?.aborted).toBe(true);
    expect(analyses).toHaveLength(2);
  } finally {
    await observer.close();
  }
});

test("监听在发送前失效或采样异常时，取消本轮并释放订阅", async () => {
  for (const failure of [false, true]) {
    const events = new AbortController();
    const rounds: AbortSignal[] = [];
    const { observer, requests, writes } = fixture({
      async capture(_cover, signal) {
        rounds.push(signal);
        if (failure) {
          throw new Error("合成采样失败");
        }
        return { image: "synthetic", invalidated: events.signal };
      },
      async verify() {
        events.abort();
        return true;
      },
    });
    try {
      observer.start(1, model);
      await Bun.sleep(0);
      expect(requests()).toBe(0);
      expect(writes).toHaveLength(0);
      expect(rounds[0]?.aborted).toBe(true);
    } finally {
      await observer.close();
    }
  }
});

test("同一帧不重复发送，停止后无唤醒，遮罩句柄每轮重新向宿主索取", async () => {
  let cover = [1];
  const { observer, writes, timers, fire, requests, covers } = fixture({
    cover: () => cover,
  });
  try {
    expect(observer.status().active).toBe(false);
    observer.start(5, model);
    await Bun.sleep(0);
    expect(writes).toEqual(["风景"]);

    cover = [1, 2];
    fire(300_000);
    await Bun.sleep(0);
    expect(requests()).toBe(1);
    expect(writes).toHaveLength(1);
    expect(covers).toEqual([[1], [1, 2]]);

    observer.stop();
    expect(timers.size).toBe(0);
  } finally {
    await observer.close();
  }
});

test("分析或保存失败后不重复发送相同画面，画面变化才重新分析", async () => {
  for (const failure of ["analyze", "save"]) {
    let image = "frame-1";
    let calls = 0;
    const { observer, fire } = fixture({
      async capture() {
        return { image };
      },
      async analyze() {
        calls++;
        if (failure === "analyze") {
          throw new Error("PRIVATE");
        }
        return finding;
      },
      save() {
        throw new Error("PRIVATE");
      },
    });

    try {
      observer.start(1, model);
      await Bun.sleep(0);
      expect(observer.status().note).toContain("失败");
      expect(observer.status().note).not.toContain("PRIVATE");
      expect(observer.status().nextCheck).toBeGreaterThan(Date.now());

      fire(60_000);
      await Bun.sleep(0);
      expect(calls).toBe(1);
      expect(observer.status().attempts).toBe(1);

      image = "frame-2";
      fire(60_000);
      await Bun.sleep(0);
      expect(calls).toBe(2);
      expect(observer.status().attempts).toBe(2);
    } finally {
      await observer.close();
    }
  }
});

test("发送前与提交前分别核验桌面状态", async () => {
  for (const rejectedAt of [1, 2]) {
    let checks = 0;
    const { observer, writes, requests } = fixture({
      async verify() {
        return ++checks !== rejectedAt;
      },
    });

    try {
      observer.start(1, model);
      await Bun.sleep(0);

      expect(checks).toBe(rejectedAt);
      expect(requests()).toBe(rejectedAt - 1);
      expect(writes).toHaveLength(0);
      expect(observer.status().note).toContain("桌面已锁定或切换");
    } finally {
      await observer.close();
    }
  }
});

test("停用并重启后，迟到的旧分析不能进入新授权", async () => {
  const late = Promise.withResolvers<typeof finding>();
  const signals: AbortSignal[] = [];
  const { observer, writes, timers } = fixture({
    async analyze(_model, _image, signal) {
      signals.push(signal);
      return signals.length === 1 ? late.promise : finding;
    },
  });

  try {
    observer.start(1, model);
    await Bun.sleep(0);
    expect(timers.has(60_000)).toBe(false);

    observer.stop();
    expect(signals[0]?.aborted).toBe(true);
    observer.start(15, model);
    await Bun.sleep(0);

    late.resolve(finding);
    await Bun.sleep(0);
    expect(writes).toEqual(["风景"]);
    expect(observer.status().minutes).toBe(15);
    expect([...timers.keys()]).toEqual([900_000]);
  } finally {
    await observer.close();
  }
});

test("超时撤销在途观察，关闭后不能重启", async () => {
  const pending = Promise.withResolvers<typeof finding>();
  const { observer, fire, writes, timers } = fixture({ analyze: () => pending.promise });
  observer.start(1, model);
  await Bun.sleep(0);

  fire(150_000);
  pending.resolve(finding);
  await Bun.sleep(0);
  expect(observer.status().active).toBe(false);
  expect(observer.status().note).toContain("超时");
  expect(writes).toHaveLength(0);
  expect(timers.size).toBe(0);

  await observer.close();
  expect(() => observer.start(1, model)).toThrow();
});

test("拒绝未规范化的周期和纯文字模型，故障状态脱敏", async () => {
  const { observer } = fixture({
    async capture() {
      throw new Error("PRIVATE");
    },
  });
  try {
    for (const minutes of [0, 3, 30, 1.5]) {
      expect(() => observer.start(minutes, model)).toThrow();
    }
    expect(() => observer.start(5, { ...model, textOnly: true })).toThrow();

    observer.start(1, model);
    await Bun.sleep(0);
    expect(observer.status().note).toContain("失败");
    expect(observer.status().note).not.toContain("PRIVATE");
  } finally {
    await observer.close();
  }
});

test("采样过程中新增的设置窗口没有遮罩，本轮不能发往模型", async () => {
  let windows = [1, 2];
  const { observer, requests } = fixture({
    cover: () => windows,
    async capture() {
      windows = [1, 2, 3];
      return { image: "synthetic" };
    },
  });

  try {
    observer.start(1, model);
    await Bun.sleep(0);

    expect(requests()).toBe(0);
    expect(observer.status().note).toContain("窗口已变化");
  } finally {
    await observer.close();
  }
});
