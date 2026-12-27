export type Area = { x: number; y: number; width: number; height: number };

export type Point = { x: number; y: number };

/**
 * 计算弹窗放置区域，有光标时优先放光标右下 14px 并按边独立翻转，否则停靠工作区右下。
 */
export function place(
  work: Area,
  size: { width: number; height: number },
  cursor?: Point,
  scale = 1,
): Area {
  const margin = Math.max(
    0,
    Math.min(Math.round(16 * scale), Math.floor((Math.min(work.width, work.height) - 1) / 2)),
  );
  const gap = 14 * scale;

  // CSS 像素转物理像素，向上取整避免缩放后内容被裁剪
  let w = Math.ceil(size.width * scale);
  let h = Math.ceil(size.height * scale);

  // 先限制尺寸，确保负坐标的副屏和极小工作区也能放下。
  w = Math.min(w, Math.max(work.width - margin * 2, 1));
  h = Math.min(h, Math.max(work.height - margin * 2, 1));

  let x: number;
  let y: number;

  if (cursor) {
    // 首选，光标右下 14px
    x = cursor.x + gap;
    y = cursor.y + gap;

    // 右侧放不下则向左翻转
    if (x + w > work.x + work.width - margin) {
      x = cursor.x - gap - w;
    }

    // 下方放不下则向上翻转
    if (y + h > work.y + work.height - margin) {
      y = cursor.y - gap - h;
    }
  } else {
    // 无光标，停靠工作区右下角
    x = work.x + work.width - margin - w;
    y = work.y + work.height - margin - h;
  }

  // 夹取到边距范围内，上下界倒置（极小工作区）时贴边距起点，负原点多屏同样成立
  const loX = work.x + margin;
  const loY = work.y + margin;
  x = Math.min(Math.max(x, loX), Math.max(loX, work.x + work.width - margin - w));
  y = Math.min(Math.max(y, loY), Math.max(loY, work.y + work.height - margin - h));

  return { x: Math.round(x), y: Math.round(y), width: w, height: h };
}
