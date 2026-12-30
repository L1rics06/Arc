import { ChatError } from "../chat/contracts";

/** 统一检查手动、单次和后台截图，再由受信层构造附件，拒收路径和链接。 */
export function attachment(bytes: Uint8Array) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 57 || bytes.length > 4 * 1024 * 1024) {
    throw new ChatError("截图数据无效或超过 4 MiB，请重新选择。");
  }

  const png = Buffer.from(bytes);
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (
    png.subarray(0, 16).toString("hex") !== "89504e470d0a1a0a0000000d49484452" ||
    png.subarray(-12).toString("hex") !== "0000000049454e44ae426082" ||
    !width ||
    !height ||
    width * height > 12_000_000
  ) {
    throw new ChatError("截图格式或尺寸无效，请重新选择。");
  }
  return "data:image/png;base64," + png.toString("base64");
}

/** 粘贴附件来自页面提交的数据地址。先还原字节再走与截图相同的检查，页面给的字符串不直接进入会话。 */
export function pastedAttachment(data: unknown) {
  if (typeof data !== "string" || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    throw new ChatError("粘贴的内容不是可用的 PNG 图片。");
  }
  return attachment(Buffer.from(data.slice("data:image/png;base64,".length), "base64"));
}
