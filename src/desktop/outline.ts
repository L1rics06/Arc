import { type Anchor, contour } from "./layout";

/** 点击区和渲染共用物理像素坐标，最后一次换算保留分数 CSS 像素。 */
export function drawOutline(
  size: { width: number; height: number },
  pill: Anchor,
  origin: string,
  quick: boolean,
  height: number,
) {
  const region = contour({ ...size, x: 0, y: 0 }, pill, origin, quick, height);
  const css = (px: number) => px / devicePixelRatio + "px";
  const { x, y, width, height: h, radius } = region;
  const path = "xywh(" + [x, y, width, h].map(css).join(" ") + " round " + css(radius) + ")";
  document.body.style.setProperty("--outline", path);
  return region;
}
