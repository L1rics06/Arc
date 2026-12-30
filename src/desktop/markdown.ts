import { render } from "katex";
import type { Token } from "markdown-it";
import { markers, parseMessage } from "./markdown-parser";

/** 只允许内嵌位图或显式点击的 HTTPS 图片。 */
export function imageSource(value: string) {
  if (/^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/]+=*$/i.test(value)) {
    return { src: value, host: "" };
  }
  const url = URL.parse(value);
  if (url?.protocol === "https:" && !url.username && !url.password && value.length <= 4096) {
    return { src: url.href, host: url.hostname };
  }
}

/** 远程图逐张确认，加载状态只随当前节点保留。 */
function picture(token: Token) {
  const source = imageSource(String(token.attrGet("src") ?? ""));
  const alt = token.content || "图片";
  if (!source) {
    return document.createTextNode("[" + alt + " · 不支持的图片地址]");
  }
  const box = document.createElement("span");
  box.className = "picture";
  const load = () => {
    const img = document.createElement("img");
    img.alt = alt;
    img.referrerPolicy = "no-referrer";
    img.decoding = "async";
    img.onerror = () => {
      box.textContent = alt + " · 图片加载失败";
    };
    box.replaceChildren(img);
    img.src = source.src;
  };
  if (!source.host) {
    load();
  } else {
    const button = document.createElement("button");
    button.textContent = "加载图片 · " + source.host + (token.content ? " · " + alt : "");
    button.title = source.src;
    button.onclick = load;
    box.append(button);
  }
  return box;
}

/** KaTeX 在本地生成 MathML，交给 WebView2 数学排版。错误公式保留源码。 */
function math(token: Token) {
  const node = document.createElement("span");
  const displayMode = token.markup === "$$" || token.markup === "\\[";
  node.className = displayMode ? "equation" : "inline-math";
  try {
    if (token.content.length > 4096) {
      throw new Error("公式过长");
    }
    render(token.content, node, {
      output: "mathml",
      displayMode,
      trust: false,
      strict: "error",
      throwOnError: true,
      maxExpand: 200,
      maxSize: 12,
    });
  } catch {
    const end = markers.find(([left]) => left === token.markup)?.[1] ?? "";
    node.textContent = token.markup + token.content + end;
  }
  return node;
}

const tags = new Set([
  "p",
  "em",
  "strong",
  "s",
  "ol",
  "ul",
  "li",
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "tr",
  "thead",
  "tbody",
  "th",
  "td",
]);

/** 解析器只决定结构，页面不接收任意 HTML、属性或导航指令。 */
function container(token: Token, open: (url: string) => void) {
  const node = document.createElement(tags.has(token.tag) ? token.tag : "span");
  if (token.type === "link_open") {
    const href = String(token.attrGet("href") ?? "");
    const url = URL.parse(href);
    if (url?.protocol === "https:" && !url.username && !url.password) {
      node.className = "web-link";
      node.tabIndex = 0;
      node.setAttribute("role", "link");
      node.title = href;
      node.dataset.host = url.hostname;
      node.onclick = (event) => {
        if (!(event.target as Element).closest(".picture")) {
          open(href);
        }
      };
      node.onkeydown = (event) => {
        if (event.target === node && event.key === "Enter" && !event.repeat) {
          open(href);
        }
      };
    }
  }
  if (token.tag === "td" || token.tag === "th") {
    const alignment = /^text-align:(left|right|center)$/.exec(String(token.attrGet("style")));
    if (alignment) {
      node.style.textAlign = alignment[1]!;
    }
  }
  if (token.tag === "ol" && token.attrGet("start")) {
    node.setAttribute("start", String(token.attrGet("start")));
  }
  return node;
}

/** 只构造白名单节点，文本中看起来像标签的内容仍是文本。 */
function appendTokens(root: HTMLElement, tokens: Token[], open: (url: string) => void) {
  let parent = root;
  for (const token of tokens) {
    if (token.hidden) {
      continue;
    }
    if (token.nesting === -1) {
      parent = parent.parentElement ?? root;
      continue;
    }
    if (token.nesting === 1) {
      const node = container(token, open);
      parent.append(node);
      parent = node;
      continue;
    }

    switch (token.type) {
      case "inline":
        appendTokens(parent, token.children ?? [], open);
        break;
      case "formula":
        parent.append(math(token));
        break;
      case "image":
        parent.append(picture(token));
        break;
      case "code_inline":
      case "code_block":
      case "fence": {
        const code = document.createElement("code");
        code.textContent = token.content;
        if (token.type === "code_inline") {
          parent.append(code);
        } else {
          const pre = document.createElement("pre");
          pre.append(code);
          parent.append(pre);
        }
        break;
      }
      case "softbreak":
      case "hardbreak":
        parent.append(document.createElement("br"));
        break;
      case "hr":
        parent.append(document.createElement("hr"));
        break;
      default:
        parent.append(document.createTextNode(token.content));
    }
  }
}

/** 每条消息独立渲染，解析失败时保留原文。 */
export function renderMarkdown(text: string, open: (url: string) => void) {
  const content = document.createElement("div");
  content.className = "markdown";
  try {
    appendTokens(content, parseMessage(text), open);
  } catch {
    content.textContent = text;
    content.style.whiteSpace = "pre-wrap";
  }
  return content;
}
