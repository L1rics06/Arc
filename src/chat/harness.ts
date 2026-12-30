import { decide } from "./agent";
import type { ChatMessage } from "./contracts";
import { desktopPrompt } from "./persona";

export const choices = {
  historyTurns: [4, 8, 16, 32],
  maxTokens: [1024, 2048, 4096, 8192],
  timeoutSeconds: [30, 60, 120],
  style: ["auto", "brief", "study"],
} as const;

export type HarnessSettings = {
  readonly [K in keyof typeof choices]: (typeof choices)[K][number];
};

export const defaults: HarnessSettings = Object.freeze({
  historyTurns: 8,
  maxTokens: 2048,
  timeoutSeconds: 120,
  style: "auto",
});

/** 窗口和本地文件共用同一白名单，不接纳自定义地址、系统指令或无限预算。 */
export function readHarness(value: unknown): HarnessSettings | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return;
  }
  const data = value as HarnessSettings;
  for (const key of Object.keys(choices) as (keyof HarnessSettings)[]) {
    const allowed: readonly unknown[] = choices[key];
    if (!allowed.includes(data[key])) {
      return;
    }
  }
  const { historyTurns, maxTokens, timeoutSeconds, style } = data;
  return Object.freeze({ historyTurns, maxTokens, timeoutSeconds, style });
}

/** 策略只能从本轮可见的完整问答中选取后缀，不能自行补充历史。 */
export interface Harness {
  settings(): HarnessSettings;
  context(history: readonly ChatMessage[]): number;
  prompt: typeof desktopPrompt;
  decide: typeof decide;
  searchIntent(question: string): string | undefined;
}

export const basicHarness: Harness = {
  settings: () => defaults,
  context: (history) => history.length / 2,
  prompt: desktopPrompt,
  decide,
  searchIntent(question) {
    const prefix =
      /^(?:请帮我|请|帮我)?(?:联网(?:搜索|搜一下|搜|查一下|查)|搜一下|查资料|搜论文|查论文|\/search)[：:\s]*/iu;
    return prefix.test(question) ? question.replace(prefix, "").trim() || question : undefined;
  },
};

/** 先限制可见范围，再允许策略缩减。来源卡、检索片段和旧图片都不作为前文重发。 */
export function selectContext(
  history: readonly ChatMessage[],
  limit: number,
  policy: Harness["context"],
) {
  const visible = Object.freeze(
    history.slice(-2 * limit).map(({ role, text }) => Object.freeze({ role, text })),
  );
  const count = policy(visible);
  if (!Number.isSafeInteger(count) || count <= 0) {
    return [];
  }
  return visible.slice(-2 * Math.min(limit, count));
}
