import { dlopen, type Pointer } from "bun:ffi";
import type { Area } from "./layout";

const gdi = dlopen("gdi32.dll", {
  CreateRoundRectRgn: { args: ["i32", "i32", "i32", "i32", "i32", "i32"], returns: "ptr" },
  DeleteObject: { args: ["ptr"], returns: "i32" },
}).symbols;
const user = dlopen("user32.dll", {
  SetWindowRgn: { args: ["ptr", "ptr", "i32"], returns: "i32" },
}).symbols;

/** 原生裁剪同时约束点击区域，避免透明角落遮住下方窗口。 */
export function roundWindow(hwnd: Pointer, frame: Area, radius: number, x = 0, y = 0) {
  // GDI 区域只有开和关两种像素。向外让出弧线附近的混色像素，由 WebView2 绘制平滑边缘。
  const d = Math.max(1, Math.round(Math.min(frame.height, frame.width, 2 * radius)) - 10);
  const region = gdi.CreateRoundRectRgn(x, y, x + frame.width + 1, y + frame.height + 1, d, d);
  // 成功后区域由 Windows 接管，仅失败时自行释放。
  if (region && !user.SetWindowRgn(hwnd, region, 1)) {
    gdi.DeleteObject(region);
  }
}
