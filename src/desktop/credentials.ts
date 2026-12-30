import { dlopen, type Pointer, ptr, read } from "bun:ffi";
import type { ApiProfile } from "../providers/api";

const vault = dlopen("advapi32.dll", {
  CredReadW: { args: ["ptr", "u32", "u32", "ptr"], returns: "i32" },
  CredWriteW: { args: ["ptr", "u32"], returns: "i32" },
  CredDeleteW: { args: ["ptr", "u32", "u32"], returns: "i32" },
  CredFree: { args: ["ptr"], returns: "void" },
}).symbols;
const ui = dlopen("credui.dll", {
  CredUIPromptForCredentialsW: {
    args: ["ptr", "ptr", "ptr", "u32", "ptr", "u32", "ptr", "u32", "ptr", "u32"],
    returns: "u32",
  },
}).symbols;

const generic = 1;
const localMachine = 2;
const deepSeek = "Arc/DeepSeek";

/** 用规范化后的完整接口隔离凭据，配置文件不能指定任意 Windows 凭据名。 */
function targetName(api: ApiProfile) {
  const id = new Bun.CryptoHasher("sha256")
    .update(JSON.stringify([api.protocol, api.auth, api.endpoint]))
    .digest("hex");
  return "Arc/API/" + id;
}

export function savedApiKey(api?: ApiProfile) {
  if (api && api.auth !== "none") {
    return readKey(targetName(api));
  }
}

/** 只在对应连接已移除或成功换址后清理旧密钥。 */
export function forgetApiKey(api: ApiProfile) {
  const target = wide(targetName(api));
  return api.auth === "none" || !!vault.CredDeleteW(ptr(target), generic, 0, 0);
}

export function savedDeepSeekKey() {
  return readKey(deepSeek);
}

function wide(text: string) {
  return Buffer.from(text + "\0", "utf16le");
}

/** 只读本应用的通用凭据。结构偏移对应 Windows x64 的 CREDENTIALW。 */
function readKey(name: string): string | undefined {
  const target = wide(name);
  const result = new BigUint64Array(1);
  if (!vault.CredReadW(ptr(target), generic, 0, ptr(result))) {
    return;
  }

  const record = Number(result[0]) as Pointer;
  try {
    const size = read.u32(record, 32);
    const blob = read.ptr(record, 40) as Pointer;
    if (!blob || !size || size > 1024 || size % 2 !== 0) {
      return;
    }

    // 这块内存只归 CredFree 管理。先复制码元，避免 Bun 在回收 Buffer 时再次释放原生地址。
    const units = new Uint16Array(size / 2);
    for (let i = 0; i < units.length; i++) {
      units[i] = read.u16(blob, i * 2);
    }
    const key = String.fromCharCode(...units);
    units.fill(0);
    return key;
  } finally {
    vault.CredFree(record);
  }
}

/** 密码框由 Windows 绘制。取消不修改已有凭据，窗口脚本和命令行均拿不到密钥。 */
export function configureDeepSeek() {
  return configureKey(
    deepSeek,
    "DeepSeek",
    "在密码栏输入 DeepSeek API Key。确定后将保存到当前用户的 Windows 凭据管理器，并启用 deepseek-flash。",
  );
}

/** 用户可在系统窗口独立核对密钥的目的地。 */
export function configureApiKey(api: ApiProfile) {
  return configureKey(
    targetName(api),
    "API",
    "在密码栏输入 API Key，将保存至 Windows 凭据管理器。请核对请求地址：\n" + api.endpoint,
  );
}

function configureKey(name: string, label: string, hint: string) {
  const target = wide(name);
  const account = wide(label === "API" ? "Arc API Key" : "DeepSeek API Key");
  const caption = wide("Arc · 设置 " + label);
  const message = wide(hint);
  const info = Buffer.alloc(40);
  info.writeUInt32LE(info.length);
  info.writeBigUInt64LE(BigInt(ptr(message)), 16);
  info.writeBigUInt64LE(BigInt(ptr(caption)), 24);

  const user = Buffer.alloc(1024);
  account.copy(user);
  const password = Buffer.alloc(1024);
  try {
    // 通用密码、始终显示、只读用户名、禁止对话框自行保存。
    const flags = 0x40000 | 0x80 | 0x100000 | 0x02;
    const code = ui.CredUIPromptForCredentialsW(
      ptr(info),
      ptr(target),
      null,
      0,
      ptr(user),
      user.length / 2,
      ptr(password),
      password.length / 2,
      null,
      flags,
    );
    if (code === 1223) {
      return false;
    }

    const size = password.indexOf("\0", 0, "utf16le");
    const format = name === deepSeek ? /^sk-[\w-]+$/ : /^[!-~]+$/;
    if (code || size <= 0 || !format.test(password.toString("utf16le", 0, size))) {
      throw new Error("API 凭据无效");
    }

    // 只在确认后写入当前用户、本机范围。所有指针仅在同步调用期间有效。
    const record = Buffer.alloc(80);
    record.writeUInt32LE(generic, 4);
    record.writeBigUInt64LE(BigInt(ptr(target)), 8);
    record.writeUInt32LE(size, 32);
    record.writeBigUInt64LE(BigInt(ptr(password)), 40);
    record.writeUInt32LE(localMachine, 48);
    record.writeBigUInt64LE(BigInt(ptr(account)), 72);
    if (!vault.CredWriteW(ptr(record), 0)) {
      throw new Error("无法保存 API 凭据");
    }
    return true;
  } finally {
    password.fill(0);
  }
}
