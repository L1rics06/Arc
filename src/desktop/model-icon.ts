import glm from "@lobehub/icons-static-svg/icons/chatglm-color.svg" with { type: "text" };
import claude from "@lobehub/icons-static-svg/icons/claude-color.svg" with { type: "text" };
import cohere from "@lobehub/icons-static-svg/icons/cohere-color.svg" with { type: "text" };
import deepseek from "@lobehub/icons-static-svg/icons/deepseek.svg" with { type: "text" };
import doubao from "@lobehub/icons-static-svg/icons/doubao-color.svg" with { type: "text" };
import gemini from "@lobehub/icons-static-svg/icons/gemini-color.svg" with { type: "text" };
import gemma from "@lobehub/icons-static-svg/icons/gemma-color.svg" with { type: "text" };
import grok from "@lobehub/icons-static-svg/icons/grok.svg" with { type: "text" };
import hunyuan from "@lobehub/icons-static-svg/icons/hunyuan-color.svg" with { type: "text" };
import kimi from "@lobehub/icons-static-svg/icons/kimi-color.svg" with { type: "text" };
import llama from "@lobehub/icons-static-svg/icons/meta-color.svg" with { type: "text" };
import minimax from "@lobehub/icons-static-svg/icons/minimax-color.svg" with { type: "text" };
import mistral from "@lobehub/icons-static-svg/icons/mistral-color.svg" with { type: "text" };
import openai from "@lobehub/icons-static-svg/icons/openai.svg" with { type: "text" };
import perplexity from "@lobehub/icons-static-svg/icons/perplexity.svg" with { type: "text" };
import qwen from "@lobehub/icons-static-svg/icons/qwen.svg" with { type: "text" };
import spark from "@lobehub/icons-static-svg/icons/spark-color.svg" with { type: "text" };
import step from "@lobehub/icons-static-svg/icons/stepfun-color.svg" with { type: "text" };
import ernie from "@lobehub/icons-static-svg/icons/wenxin-color.svg" with { type: "text" };

// 构建时只引入支持的图标。服务返回的模型名只能选中白名单，不能生成文件路径或远程请求。
const icons = {
  deepseek,
  glm,
  openai,
  claude,
  gemini,
  qwen,
  grok,
  kimi,
  mistral,
  llama,
  minimax,
  doubao,
  hunyuan,
  ernie,
  gemma,
  cohere,
  perplexity,
  step,
  spark,
};
type Family = keyof typeof icons;

const families: [RegExp, Family][] = [
  [/^deepseek/, "deepseek"],
  [/^(?:chatglm|glm|zhipu|zai)/, "glm"],
  [/^(?:gpt|chatgpt|openai|o[134](?:$|[-.])|codex)/, "openai"],
  [/^(?:claude|anthropic)/, "claude"],
  [/^gemini/, "gemini"],
  [/^(?:qwen|qwq|qvq)/, "qwen"],
  [/^grok/, "grok"],
  [/^(?:kimi|moonshot)/, "kimi"],
  [/^(?:mistral|mixtral|codestral|pixtral|ministral)/, "mistral"],
  [/^(?:llama|meta-llama)/, "llama"],
  [/^(?:minimax|abab)/, "minimax"],
  [/^(?:doubao|seed-)/, "doubao"],
  [/^hunyuan/, "hunyuan"],
  [/^(?:ernie|wenxin)/, "ernie"],
  [/^gemma/, "gemma"],
  [/^(?:cohere|command-)/, "cohere"],
  [/^(?:sonar|perplexity)/, "perplexity"],
  [/^step(?:fun|[-\d])/, "step"],
  [/^spark/, "spark"],
];

/** 识别原始型号和网关前缀，蒸馏版优先匹配型号开头的系列。 */
export function modelFamily(model: string) {
  const name = model.toLowerCase().split(" · ")[0]!.split("/").at(-1)!;
  return families.find(([pattern]) => pattern.test(name))?.[1];
}

const tints: Partial<Record<Family, string>> = {
  deepseek: "#749aff",
  qwen: "#9a90ff",
  perplexity: "#6ad5d7",
};

/** 只将本地图标作为 CSS 图片加载。无对应图标时恢复 Arc 光球。 */
export function showModelIcon(model: string, root: HTMLElement = document.documentElement) {
  const family = modelFamily(model);
  if (root.dataset.family === (family ?? "arc")) {
    return;
  }

  root.dataset.family = family ?? "arc";
  if (!family) {
    if (root === document.documentElement) {
      root.style.removeProperty("--model-icon");
    } else {
      root.style.setProperty("--model-icon", "initial");
    }
    return;
  }
  const svg = icons[family].replaceAll("currentColor", tints[family] ?? "#f1f4ff");
  root.style.setProperty(
    "--model-icon",
    'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")',
  );
}
