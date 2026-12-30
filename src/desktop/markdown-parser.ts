import MarkdownIt, { type StateInline, type Token } from "markdown-it";

const parser = new MarkdownIt({ html: false, linkify: false, maxNesting: 32 });
export const markers = [
  ["$$", "$$"],
  ["\\[", "\\]"],
  ["\\(", "\\)"],
  ["$", "$"],
] as const;

/** 在 Markdown 消费反斜线前识别公式。代码块和行内代码由解析器独立消费。 */
function formula(state: StateInline, silent: boolean) {
  const { src, pos, posMax } = state;
  const pair = markers.find(([left]) => src.startsWith(left, pos));
  if (!pair) {
    return false;
  }
  const [left, right] = pair;
  const start = pos + left.length;
  if (left === "$" && /\s/.test(src[start] ?? "")) {
    return false;
  }
  let end = start;
  while (end < posMax && end - start <= 4096) {
    if (src.startsWith(right, end)) {
      break;
    }
    if (left === "$" && src[end] === "\n") {
      return false;
    }
    end += src[end] === "\\" ? 2 : 1;
  }
  if (end + right.length > posMax || !src.startsWith(right, end) || end === start) {
    return false;
  }
  if (left === "$" && (/\s/.test(src[end - 1]!) || /\d/.test(src[end + 1] ?? ""))) {
    return false;
  }
  if (!silent) {
    const token = state.push("formula", "", 0);
    token.content = src.slice(start, end);
    token.markup = left;
  }
  state.pos = end + right.length;
  return true;
}

parser.inline.ruler.before("escape", "formula", formula);

// 独占多行的公式可以包含空行、列表符号和矩阵分隔符。
parser.block.ruler.before(
  "fence",
  "display_math",
  (state, start, end, silent) => {
    const first = state.getLines(start, start + 1, state.blkIndent, false).trim();
    if (first !== "$$" && first !== "\\[") {
      return false;
    }
    const right = first === "$$" ? "$$" : "\\]";
    for (let i = start + 1; i < end && i - start < 256; i++) {
      if (state.getLines(i, i + 1, state.blkIndent, false).trim() !== right) {
        continue;
      }
      if (!silent) {
        const token = state.push("formula", "", 0);
        token.markup = first;
        token.content = state.getLines(start + 1, i, state.blkIndent, false);
        state.line = i + 1;
      }
      return true;
    }
    return false;
  },
  { alt: ["paragraph", "blockquote", "list"] },
);

/** 历史保留原文，展示时生成独立语法树。 */
export function parseMessage(text: string) {
  return parser.parse(text, {});
}

/** 宿主重解同一份 Markdown，核对完整链接，包括解析器编码的中文路径。 */
export function messageHasLink(text: string, href: string) {
  try {
    return parseMessage(text).some((block) =>
      block.children?.some((token) => token.type === "link_open" && token.attrGet("href") === href),
    );
  } catch {
    return false;
  }
}
