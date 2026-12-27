import { dlopen, type Pointer, ptr, read } from "bun:ffi";

const vault = dlopen("advapi32.dll", {
  CredReadW: { args: ["ptr", "u32", "u32", "ptr"], returns: "i32" },
  CredWriteW: { args: ["ptr", "u32"], returns: "i32" },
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
const target = wide("Arc/DeepSeek");
const account = wide("DeepSeek API Key");
const caption = wide("Arc · 设置 DeepSeek");
const message = wide(
  "在密码栏输入 DeepSeek API Key。确定后将保存到当前用户的 Windows 凭据管理器，并启用 deepseek-flash。",
);

function wide(text: string) {
  return Buffer.from(text + "\0", "utf16le");
}

/** 只读本应用的通用凭据。结构偏移对应 Windows x64 的 CREDENTIALW。 */
export function savedDeepSeekKey(): string | undefined {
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
    if (code || size <= 0 || !/^sk-[\w-]+$/.test(password.toString("utf16le", 0, size))) {
      throw new Error("DeepSeek 凭据无效");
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
      throw new Error("无法保存 DeepSeek 凭据");
    }
    return true;
  } finally {
    password.fill(0);
  }
}
