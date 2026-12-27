import { readFileSync } from "node:fs";
import { join } from "node:path";

type Face = { file: string; ranges: string };

/** 从随包附带的 Fontsource 索引查字形。路径只取自构建产物，页面不能指定文件。 */
export function fontIndex(directory: string) {
  const css = readFileSync(join(directory, "index.css"), "utf8");
  const glyphs = new Map<number, Face>();

  for (const rule of css.split("@font-face")) {
    const file = rule.match(/url\(\.\/files\/([\w.-]+\.woff2)\)/)?.[1];
    const ranges = rule.match(/unicode-range:\s*([^;]+)/)?.[1];
    if (!file || !ranges) {
      continue;
    }

    const face = { file, ranges };
    for (const [, start, end] of ranges.matchAll(/U\+([\dA-F]+)(?:-([\dA-F]+))?/gi)) {
      const last = Number.parseInt(end ?? start!, 16);
      for (let code = Number.parseInt(start!, 16); code <= last; code++) {
        // 多个分片共享标点，优先使用排在前面的拉丁字形。
        if (!glyphs.has(code)) {
          glyphs.set(code, face);
        }
      }
    }
  }

  /** 每个 WebView 单独记账。只注入当前文字缺少的分片，不把整套字库塞进首屏 HTML。 */
  return (execute: (js: string) => void) => {
    const loaded = new Set<Face>();
    return (text: string) => {
      for (const character of text) {
        const face = glyphs.get(character.codePointAt(0)!);
        if (!face || loaded.has(face)) {
          continue;
        }

        const data = readFileSync(join(directory, "files", face.file)).toString("base64");
        const rule =
          '@font-face{font-family:"Noto Sans SC";font-weight:100 900;unicode-range:' +
          face.ranges +
          ";src:url(data:font/woff2;base64," +
          data +
          ') format("woff2")}';
        execute(
          "document.head.appendChild(document.createElement('style')).textContent=" +
            JSON.stringify(rule),
        );
        loaded.add(face);
      }
    };
  };
}

let factory: ReturnType<typeof fontIndex> | undefined;

/** 共享只读索引，窗口销毁时连同已装入的字体一同释放。 */
export function windowFonts(execute: (js: string) => void) {
  factory ??= fontIndex("../Resources/app/fonts");
  return factory(execute);
}
