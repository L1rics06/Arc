import { send } from "./bridge";

/** 指针捕获能跨越窗口边缘。超过阈值才移动，拖动结束后吞掉同一次释放产生的点击。 */
export function draggable(handle: HTMLElement) {
  let start: PointerEvent | undefined;
  let moved = false;

  handle.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) {
      return;
    }
    moved = false;
    const control = event.target.closest("button, input, label, textarea, a");
    if (control && control !== handle) {
      return;
    }

    start = event;
    handle.setPointerCapture(event.pointerId);
    // 记录按下瞬间的抓取点，跨进程消息稍晚到达时也不会丢失开头的位移。
    send("drag", {
      x: Math.round(event.clientX * devicePixelRatio),
      y: Math.round(event.clientY * devicePixelRatio),
    });
  });

  handle.addEventListener("pointermove", (event) => {
    if (!start || event.pointerId !== start.pointerId) {
      return;
    }
    if (!moved && Math.hypot(event.screenX - start.screenX, event.screenY - start.screenY) < 4) {
      return;
    }
    moved = true;
    handle.classList.add("dragging");
    send("drag", "move");
  });

  function finish(event: PointerEvent) {
    if (!start || event.pointerId !== start.pointerId) {
      return;
    }
    start = undefined;
    handle.classList.remove("dragging");
    send("drag", moved ? "end" : "cancel");
  }
  handle.addEventListener("pointerup", finish);
  handle.addEventListener("pointercancel", finish);
  handle.addEventListener("lostpointercapture", finish);
  handle.addEventListener(
    "click",
    (event) => {
      if (moved && event.detail > 0) {
        event.stopImmediatePropagation();
        event.preventDefault();
        moved = false;
      }
    },
    true,
  );
}
