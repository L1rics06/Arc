import { send } from "./bridge";
import { draggable } from "./drag";
import type { Anchor } from "./layout";
import { showModelIcon } from "./model-icon";
import { advance } from "./motion";
import { drawOutline } from "./outline";

declare global {
  interface Window {
    arcState(mode: "ready" | "busy" | "idle", model: string): void;
    arcBubble(
      expanded: boolean,
      revision: number,
      pill: Anchor,
      size: { width: number; height: number },
      immediate: boolean,
    ): void;
  }
}

const dock = document.getElementById("dock")!;
const bubble = document.getElementById("bubble")!;
draggable(dock);
draggable(bubble.querySelector("header")!);
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
let animation = 0;
let spring = { position: 0, velocity: 0 };
let expanded = false;
let timeout: number | undefined;

window.arcState = (mode, model) => {
  showModelIcon(model);
  dock.className = mode;
  dock.querySelector("span")!.textContent =
    mode === "ready" ? "已回答" : mode === "busy" ? "回答中" : "Arc";
};

/** 给用户留出阅读和点击时间。暂停期间不重复计时，收起后清除回调。 */
function schedule() {
  clearTimeout(timeout);
  if (expanded && !bubble.matches(":hover, :focus-within")) {
    timeout = window.setTimeout(() => send("dismiss"), 12000);
  }
}

/** 胶囊和搭话共用一个窗口。宿主按同一进度更新原生点击区域。 */
window.arcBubble = (next, revision, pill, size, immediate) => {
  cancelAnimationFrame(animation);
  expanded = next;
  dock.inert = next;
  bubble.inert = !next;
  const { width, height, offset } = pill;
  dock.style.width = width / devicePixelRatio + "px";
  dock.style.height = height / devicePixelRatio + "px";
  dock.style.left = (offset?.x ?? size.width - width) / devicePixelRatio + "px";
  dock.style.top = (offset?.y ?? size.height - height) / devicePixelRatio + "px";
  schedule();

  const target = next ? 1000 : 0;
  let last = performance.now();
  function draw(time: number) {
    const seconds = Math.min(0.022, Math.max(0, time - last) / 1000);
    last = time;
    spring =
      immediate || reduced.matches
        ? { position: target, velocity: 0 }
        : advance(spring, target, seconds, expanded ? 21 : 28);

    const progress = Math.max(0, Math.min(1, spring.position / 1000));
    drawOutline(size, pill, "right bottom", false, height + (size.height - height) * progress);
    dock.style.opacity = String(Math.max(0, 1 - progress * 3));
    bubble.style.opacity = String(Math.max(0, (progress - 0.35) / 0.65));
    send("shape", { revision, progress });
    if (spring.position !== target || spring.velocity !== 0) {
      animation = requestAnimationFrame(draw);
    }
  }
  draw(last);
};

dock.onclick = () => send("expand");
dock.oncontextmenu = (event) => {
  event.preventDefault();
  send("preview");
};
bubble.onmouseenter = schedule;
bubble.onmouseleave = schedule;
bubble.addEventListener("focusin", schedule);
bubble.addEventListener("focusout", () => queueMicrotask(schedule));
document.getElementById("reply")!.onclick = () => send("expand");
document.getElementById("quiet")!.onclick = () => send("quiet");
document.getElementById("close")!.onclick = () => send("dismiss");
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && expanded) {
    send("dismiss");
  }
});
