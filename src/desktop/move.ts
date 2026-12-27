import { dlopen, ptr } from "bun:ffi";
import { type BrowserWindow, Screen } from "./host";
import { type Area, constrain, type Point } from "./layout";

const user = dlopen("user32.dll", {
  GetCursorPos: { args: ["ptr"], returns: "i32" },
}).symbols;

/** 只根据本机指针的物理位移移动自己的窗口，页面不提供绝对位置或窗口句柄。 */
export function windowDrag(win: BrowserWindow) {
  const cursor = new Int32Array(2);
  let start:
    | { grip: Point; region: Area; displays: ReturnType<typeof Screen.getAllDisplays> }
    | undefined;

  return (phase: unknown, region: Area) => {
    if (phase && typeof phase === "object") {
      start = undefined;
      const { x, y } = phase as Partial<Point>;
      if (
        typeof x === "number" &&
        typeof y === "number" &&
        x >= 0 &&
        x <= win.frame.width &&
        y >= 0 &&
        y <= win.frame.height
      ) {
        start = { grip: { x, y }, region, displays: Screen.getAllDisplays() };
      }
      return;
    }
    const from = start;
    if (phase !== "move") {
      start = undefined;
    }
    if (!from || (phase !== "move" && phase !== "end")) {
      return;
    }

    // 拖动时复用坐标缓冲区和按下时的屏幕列表，避免每个指针事件都创建原生 JSON 字符串。
    if (!user.GetCursorPos(ptr(cursor))) {
      return;
    }
    const point = { x: cursor[0]!, y: cursor[1]! };
    const screen = displayAt(point, from.displays);
    // 胶囊和快捷框只有部分窗口可见。边缘约束只作用于可见区域。
    const box = constrain(screen.workArea, {
      ...from.region,
      x: point.x - from.grip.x + from.region.x,
      y: point.y - from.grip.y + from.region.y,
    });
    const x = box.x - from.region.x;
    const y = box.y - from.region.y;
    win.setPosition(x, y);
    return { x, y, box, work: screen.workArea };
  };
}

/** 鼠标位于屏幕间隙或原显示器断开时，回到主屏工作区。 */
export function displayAt(point?: Point, displays?: ReturnType<typeof Screen.getAllDisplays>) {
  const display =
    point &&
    (displays ?? Screen.getAllDisplays()).find(
      ({ bounds }) =>
        point.x >= bounds.x &&
        point.y >= bounds.y &&
        point.x < bounds.x + bounds.width &&
        point.y < bounds.y + bounds.height,
    );
  return display || Screen.getPrimaryDisplay();
}
