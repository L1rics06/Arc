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
export function roundWindow(hwnd: Pointer, frame: Area, radius: number) {
  const d = Math.round(Math.min(frame.height, frame.width, 2 * radius));
  const region = gdi.CreateRoundRectRgn(0, 0, frame.width + 1, frame.height + 1, d, d);
  // 成功后区域由 Windows 接管，仅失败时自行释放。
  if (region && !user.SetWindowRgn(hwnd, region, 1)) {
    gdi.DeleteObject(region);
  }
}
