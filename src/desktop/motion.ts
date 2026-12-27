const pill = "inset(calc(100% - 40px) 0 0 calc(100% - 116px) round 20px)";
const full = "inset(0px 0px 0px 0px round 27px)";

/** 面板以触发它的边角为中心显示。中断动画时从当前可见位置过渡。 */
export function reveal(el: HTMLElement, origin: string, compact: boolean) {
  const current = getComputedStyle(el);
  const start = el.getAnimations().length
    ? { transform: current.transform, opacity: current.opacity, clipPath: current.clipPath }
    : undefined;
  for (const animation of el.getAnimations()) {
    animation.cancel();
  }

  el.style.transformOrigin = origin;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return;
  }
  const from = compact
    ? { transform: "scale(.91)", opacity: 0.2 }
    : { clipPath: pill, opacity: 0.85 };
  const to = compact ? { transform: "scale(1)", opacity: 1 } : { clipPath: full, opacity: 1 };
  el.animate([start ?? from, to], {
    duration: compact ? 180 : 340,
    easing: "cubic-bezier(.18,.92,.24,1.04)",
  });
}

/** 收起可以被新一次唤起打断，旧动画取消时不再通知宿主关闭窗口。 */
export async function dismiss(el: HTMLElement, compact: boolean, done: () => void) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    done();
    return;
  }
  const style = getComputedStyle(el);
  const start = {
    transform: style.transform,
    opacity: style.opacity,
    clipPath: style.clipPath === "none" ? full : style.clipPath,
  };
  for (const animation of el.getAnimations()) {
    animation.cancel();
  }
  const closing = el.animate(
    [
      start,
      compact
        ? { opacity: 0, transform: "scale(.93)", clipPath: full }
        : { opacity: 0.65, clipPath: pill },
    ],
    {
      duration: compact ? 145 : 220,
      easing: "cubic-bezier(.55,0,.85,.35)",
      fill: "forwards",
    },
  );
  try {
    await closing.finished;
    done();
  } catch {
    // 新的展开已取消本次收起。
  }
}
