export type Area = { x: number; y: number; width: number; height: number };

export type Point = { x: number; y: number };

/** 坐标用工作区的物理像素，支持原点在左侧或上方的副屏。 */
export function constrain(work: Area, box: Area): Area {
  const x = Math.max(work.x, Math.min(box.x, work.x + work.width - box.width));
  const y = Math.max(work.y, Math.min(box.y, work.y + work.height - box.height));
  return { ...box, x, y };
}

/** 优先向左上展开，贴近边缘时调整面板，保留胶囊的实际位置。 */
export function aroundPill(work: Area, frame: Area, pill: Area) {
  return constrain(work, {
    ...frame,
    x: pill.x + pill.width - frame.width,
    y: pill.y + pill.height - frame.height,
  });
}

export type Anchor = { width: number; height: number; offset?: Point };

/** 快捷框被拖到边缘后，优先保留可见部分的位置，给确认页和长回答留足空间。 */
export function fitQuick(work: Area, frame: Area, visible: Area, origin: string) {
  const fit = constrain(work, frame);
  if (fit.y === frame.y) {
    return { frame: fit, origin };
  }

  // 向另一边展开时，让原先的顶边或底边留在松手处。两侧都不够时才挪动可见区域。
  const bottom = frame.y > fit.y;
  const y = bottom ? visible.y + visible.height - frame.height : visible.y;
  const flipped = constrain(work, { ...frame, y });
  if (Math.abs(flipped.y - y) >= Math.abs(fit.y - frame.y)) {
    return { frame: fit, origin };
  }
  return {
    frame: flipped,
    origin: origin.split(" ")[0] + (bottom ? " bottom" : " top"),
  };
}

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

/** 在固定的宿主窗口内裁出可见部分，按同一个边角展开。尺寸始终限制在客户区内。 */
export function contour(frame: Area, pill: Anchor, origin: string, quick: boolean, height: number) {
  const h = Math.max(pill.height, Math.min(frame.height, Math.round(height)));
  const span = (quick ? Math.min(frame.height, pill.height * 3.7) : frame.height) - pill.height;
  const progress = span <= 0 ? 1 : Math.min(1, (h - pill.height) / span);
  // 先展开宽度，后释放纵向空间。接近终点时水平速度自然归零。
  const width = frame.width - Math.round((frame.width - pill.width) * (1 - progress) ** 2);
  // 展开过程中按剩余空间的比例平移，收起后精确回到拖动位置。
  const x = pill.offset
    ? Math.round((pill.offset.x * (frame.width - width)) / Math.max(1, frame.width - pill.width))
    : origin.startsWith("right")
      ? frame.width - width
      : 0;
  const y = pill.offset
    ? Math.round((pill.offset.y * (frame.height - h)) / Math.max(1, frame.height - pill.height))
    : origin.endsWith("bottom")
      ? frame.height - h
      : 0;
  const radius = pill.height * (0.5 + (quick ? 0.1 : 0.175) * progress);

  return { x, y, width, height: h, radius };
}
