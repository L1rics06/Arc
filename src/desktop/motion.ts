import type { Anchor } from "./layout";
import { drawOutline } from "./outline";

export type Surface = {
  size: { width: number; height: number };
  quick: boolean;
  capture?: boolean;
  full: boolean;
  origin: string;
  height: number;
  pill: Anchor;
  revision: number;
};

type Spring = { position: number; velocity: number };

const entranceMs = 160;

/** 首次唤醒 WebView2 时可能停帧过百毫秒。限制单帧推进量，避免直接跳到动画末尾。 */
export function advanceEntrance(elapsed: number, delta: number) {
  const step = delta > 1000 / 30 ? 1000 / 60 : Math.max(0, delta);
  return Math.min(entranceMs, elapsed + step);
}

/** 仅调整截图过渡的视觉进度，布局、焦点和输入都不依赖动画完成。 */
function revealCapture(origin: string, reduced: boolean) {
  document.body.style.transformOrigin = origin;
  const animation = document.body.animate(
    reduced
      ? [{ opacity: 0.6 }, { opacity: 1 }]
      : [
          { opacity: 0.4, transform: "scale(0.95)" },
          { opacity: 1, transform: "scale(1)" },
        ],
    { duration: entranceMs, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
  );

  animation.pause();
  let elapsed = 0;
  let previous = performance.now();
  let frame = requestAnimationFrame(draw);
  function draw(time: number) {
    elapsed = advanceEntrance(elapsed, time - previous);
    previous = time;
    if (elapsed === entranceMs) {
      animation.cancel();
      return;
    }
    animation.currentTime = elapsed;
    frame = requestAnimationFrame(draw);
  }

  return () => {
    cancelAnimationFrame(frame);
    animation.cancel();
  };
}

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

/** 页面独立绘制过渡轮廓、胶囊和正文，只有动画结束才通知宿主。 */
export function createMotion(send: (action: string, value: unknown) => void) {
  const shell = document.getElementById("shell")!;
  const echo = document.getElementById("echo")!;
  const thread = document.getElementById("thread")!;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let surface: Surface;
  let spring: Spring;
  let closing = false;
  let tick = 0;
  let guard: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  let previous = 0;
  let lastHeight = -1;
  let cancelEntrance: (() => void) | undefined;

  // 隐藏或失焦的 WebView 会停发动画帧，但定时器只会降频不会停止。
  // 帧停顿时由定时器按真实时长推进弹簧，保证布局最终落到目标值。
  function pump() {
    cancelAnimationFrame(tick);
    clearTimeout(guard);
    tick = requestAnimationFrame(draw);
    guard = setTimeout(() => draw(performance.now()), 150);
  }

  function draw(time: number) {
    const { quick, height, pill, revision } = surface;
    const target = closing ? pill.height : height;
    // 短暂停顿仍逐段动画；挂起恢复后的长间隔直接落向目标，避免停在半高。
    const dt = Math.min(0.3, Math.max(0, time - previous) / 1000);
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
    }

    if (spring.position !== target || spring.velocity !== 0) {
      pump();
      return;
    }
    if (done) {
      return;
    }
    done = true;
    if (closing) {
      // 先把最后一个胶囊帧交给合成器，再交还常驻窗口；帧停顿时由定时器兜底。
      const handOver = () => {
        cancelAnimationFrame(tick);
        clearTimeout(guard);
        send("collapse", revision);
      };
      tick = requestAnimationFrame(handOver);
      guard = setTimeout(handOver, 180);
    } else {
      send("settled", revision);
    }
  }

  function start() {
    cancelAnimationFrame(tick);
    clearTimeout(guard);
    done = false;
    lastHeight = -1;
    previous = performance.now();
    draw(previous);
  }

  return {
    show(next: Surface, reset: boolean) {
      surface = next;
      cancelEntrance?.();
      if (reset || !spring) {
        // 截图完成时编辑器立即达到可输入尺寸，整框从松手的一角展开，不让光标跟着高度移动。
        spring = { position: next.capture ? next.height : next.pill.height, velocity: 0 };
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
      cancelEntrance = next.capture ? revealCapture(next.origin, reduced.matches) : undefined;
    },
    hide(revision: number) {
      cancelEntrance?.();
      surface.revision = revision;
      closing = true;
      start();
    },
  };
}
