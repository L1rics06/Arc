import type { Anchor } from "./layout";
import { drawOutline } from "./outline";

export type Surface = {
  size: { width: number; height: number };
  quick: boolean;
  full: boolean;
  origin: string;
  height: number;
  pill: Anchor;
  revision: number;
};

type Spring = { position: number; velocity: number };

/** 临界阻尼的解析解。改向只替换目标，保留当前位置和速度，不依赖显示器刷新率。 */
export function advance(state: Spring, target: number, seconds: number, speed: number): Spring {
  const delta = state.position - target;
  const slope = state.velocity + speed * delta;
  const decay = Math.exp(-speed * seconds);
  const position = target + (delta + slope * seconds) * decay;
  const velocity = (state.velocity - speed * slope * seconds) * decay;

  if (Math.abs(position - target) < 0.35 && Math.abs(velocity) < 10) {
    return { position: target, velocity: 0 };
  }
  return { position, velocity };
}

/** 以物理高度为唯一进度，驱动原生轮廓、胶囊和正文。文字始终按原始字号排版。 */
export function createMotion(send: (action: string, value: unknown) => void) {
  const shell = document.getElementById("shell")!;
  const echo = document.getElementById("echo")!;
  const thread = document.getElementById("thread")!;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let surface: Surface;
  let spring: Spring;
  let closing = false;
  let tick = 0;
  let previous = 0;
  let lastHeight = -1;

  function draw(time: number) {
    const { quick, height, pill, revision } = surface;
    const target = closing ? pill.height : height;
    // WebView 恢复可见或主线程短暂停顿时，避免在同一帧补完所有位移。
    const dt = Math.min(0.022, Math.max(0, time - previous) / 1000);
    previous = time;
    spring = reduced.matches
      ? { position: target, velocity: 0 }
      : advance(spring, target, dt, closing ? 27 : quick ? 25 : 19);

    const current = Math.round(spring.position);
    if (current !== lastHeight) {
      lastHeight = current;
      const region = drawOutline(surface.size, pill, surface.origin, quick, current);
      const span = Math.max(
        1,
        (quick ? Math.min(height, pill.height * 3.7) : height) - pill.height,
      );
      const progress = Math.min(1, Math.max(0, (current - pill.height) / span));
      const opacity = Math.max(0, (progress - 0.32) / 0.68);

      echo.style.opacity = String(Math.max(0, 1 - progress * 3.5));
      shell.style.opacity = String(opacity * opacity * (3 - 2 * opacity));
      // 让标题跟随上边缘，避免整个标题在裁剪结束前突然出现。
      const min = quick ? Math.min(height, pill.height * 3.7) : height * 0.36;
      shell.style.height =
        !quick && current === height ? "100%" : Math.max(current, min) / devicePixelRatio + "px";
      if (!quick) {
        shell.style.top = region.y / devicePixelRatio + "px";
      } else {
        shell.style.removeProperty("top");
      }
      const reveal = quick
        ? (current / (innerHeight * devicePixelRatio) - 0.6) / 0.24
        : (progress - 0.54) / 0.46;
      thread.style.opacity = String(Math.max(0, Math.min(1, reveal)));
      document.body.classList.toggle("compact", quick && !surface.full && reveal <= 0);
      send("shape", { revision, height: current });
    }

    if (spring.position !== target || spring.velocity !== 0) {
      tick = requestAnimationFrame(draw);
    } else if (closing) {
      // 先把最后一个胶囊帧交给合成器，再交还常驻窗口。
      tick = requestAnimationFrame(() => send("collapse", revision));
    } else if (!reduced.matches) {
      // 最后几帧可能舍入到同一像素。抵达目标后再次对齐原生区域，防止只留下中间帧。
      send("shape", { revision, height: target });
    }
  }

  function start() {
    cancelAnimationFrame(tick);
    lastHeight = -1;
    previous = performance.now();
    draw(previous);
  }

  return {
    show(next: Surface, reset: boolean) {
      surface = next;
      if (reset || !spring) {
        spring = { position: next.pill.height, velocity: 0 };
      }
      closing = false;
      echo.hidden = next.quick;
      echo.style.width = next.pill.width / devicePixelRatio + "px";
      echo.style.height = next.pill.height / devicePixelRatio + "px";
      echo.style.left =
        (next.pill.offset?.x ?? next.size.width - next.pill.width) / devicePixelRatio + "px";
      echo.style.top =
        (next.pill.offset?.y ?? next.size.height - next.pill.height) / devicePixelRatio + "px";
      document.body.classList.toggle("bottom", next.origin.endsWith("bottom"));
      start();
    },
    hide(revision: number) {
      surface.revision = revision;
      closing = true;
      start();
    },
  };
}
