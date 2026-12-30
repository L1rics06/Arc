import { expect, test } from "bun:test";
import { imageSource } from "../src/desktop/markdown";
import { messageHasLink, parseMessage } from "../src/desktop/markdown-parser";

/** 展开块和行内节点，核对语法边界。 */
function tokens(text: string) {
  return parseMessage(text).flatMap((t) => t.children ?? [t]);
}

test("学习笔记中的表格、标题、四种公式和图片可混排", () => {
  const result = tokens(
    "# 题目\n\n|甲|乙|\n|---|---:|\n|$a$|\\(b\\)|\n\n$$\nx+y\n$$\n\n\\[y\\]\n\n![图](https://example.org/a.png)",
  );
  const types = result.map((t) => t.type);
  expect(types).toContain("heading_open");
  expect(types).toContain("table_open");
  expect(types).toContain("image");
  expect(result.filter((t) => t.type === "formula").map((t) => t.content.trim())).toEqual([
    "a",
    "b",
    "x+y",
    "y",
  ]);
});

test("代码、美元金额、转义和未闭合公式保持文字，HTML 不产生可执行节点", () => {
  const tick = String.fromCharCode(96);
  const fence = tick.repeat(3);
  const result = tokens(
    tick +
      "$x$" +
      tick +
      "\n\n" +
      fence +
      "\n$$x$$\n" +
      fence +
      "\n\n$3 和 $5、\\$x\\$。\n\n<img src=x>\n\n$x",
  );
  expect(result.some((t) => t.type === "formula" || t.type.startsWith("html"))).toBe(false);
  expect(result.some((t) => t.content.includes("<img src=x>"))).toBe(true);
  expect(result.some((t) => t.type === "fence")).toBe(true);
});

test("内嵌位图直接展示，远程图片提供域名且拒绝危险协议", () => {
  expect(imageSource("data:image/png;base64,YQ==")?.host).toBe("");
  expect(imageSource("https://example.org/test.jpg")?.host).toBe("example.org");
  for (const src of [
    "data:image/svg+xml;base64,YQ==",
    "http://x.com",
    "https://user@x.com",
    "file:///C:/test",
    "javascript:alert(1)",
  ]) {
    expect(imageSource(src)).toBeUndefined();
  }
});

test("仅允许当前消息的完整链接目标，正确识别中文路径编码", () => {
  const text = "[学习](https://example.org/学习)";
  expect(messageHasLink(text, "https://example.org/" + encodeURIComponent("学习"))).toBe(true);
  expect(messageHasLink(text, "https://example.org")).toBe(false);
  expect(messageHasLink("![图](https://example.org/a.png)", "https://example.org/a.png")).toBe(
    false,
  );
});
