import { events, BrowserWindow, GlobalShortcut, Tray, Utils } from "./host";
import { appendFileSync } from "node:fs";
import { dlopen } from "bun:ffi";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { html } from "./panel";
import { focusView, probeKey } from "./focus";
import type { startRuntime } from "../experiments/phase0";

const out = process.env.ARC_LAB_DIR;
const mode = out ? process.env.ARC_LAB_MODE : "manual";
const key = mode === "panel" ? "F24" : "Control+Alt+F9";
const hold = Number(process.env.ARC_LAB_HOLD ?? 3000);
const pause = () => Bun.sleep(hold);
function report(event: string, data: Record<string, unknown> = {}) {
  if (!out) return;
  const row = { time: Date.now(), pid: process.pid, event, ...data };
  appendFileSync(resolve(out, "events.jsonl"), JSON.stringify(row) + "\n");
}

let runtime: ReturnType<typeof startRuntime> | undefined;
let panel: BrowserWindow | undefined;
let draft = false;
let wake = 0;
let generation = 0;
let sent = false;
const testing = mode === "panel" || mode === "child";
let exiting = false;
let timer: ReturnType<typeof setTimeout>;
const tray = mode === "child" ? undefined : new Tray({ title: testing ? "Arc · 自动验证中" : "Arc Lab" });

async function quit() {
  if (exiting) return;
  exiting = true;
  clearTimeout(timer);
  if (tray) GlobalShortcut.unregister(key);
  tray?.remove();
  try { await runtime?.stop(); }
  finally { report("exit"); Utils.quit(); }
}

function focus(win: BrowserWindow) {
  if (exiting || win !== panel || mode === "overlay") return;
  if (!focusView(win.ptr)) report("focus-unavailable");
  win.webview.executeJavascript(`window.activateField?.(${generation})`);
}

function show() {
  if (exiting) return;
  generation++;
  sent = false;
  wake = performance.now();
  report(panel ? "hot" : "create");
  if (panel) {
    if (panel.isMinimized()) panel.unminimize();
    panel.show();
    focus(panel);
    return;
  }
  const overlay = mode === "overlay";
  const win = panel = new BrowserWindow({
    title: testing ? "Arc · 自动验证中，稍后自动关闭" : "Arc Lab",
    html: html(testing, draft), sandbox: true,
    frame: { x: 160, y: 180, width: 480, height: 230 },
    transparent: overlay, passthrough: overlay,
  });
  if (overlay) {
    win.setAlwaysOnTop(true);
    win.setPosition(200, 200);
    report("overlay", { top: win.isAlwaysOnTop(), frame: win.getFrame() });
  }
  win.activate();
  const event = "host-message-" + win.webview.id;
  const input = ({ data }: {data: {detail: unknown}}) => {
    if (!testing || exiting || panel !== win || typeof data.detail !== "string") return;
    if (data.detail === "armed-" + generation && !sent) {
      sent = probeKey(win.ptr);
      report(sent ? "native-key" : "no-focus");
      return;
    }
    if (!sent || !["input-" + generation, "restored-" + generation].includes(data.detail)) return;
    sent = false;
    draft = true;
    report("input", { ms: performance.now() - wake, restored: data.detail.startsWith("restored-"), trusted: true });
  };
  events.on(event, input);
  const dom = "dom-ready-" + win.webview.id;
  const ready = () => {
    report("dom");
    focus(win);
  };
  events.once(dom, ready);
  events.once("close-" + win.id, () => {
    events.off(dom, ready);
    events.off(event, input);
    if (panel === win) panel = undefined;
    report("closed");
  });
}

const bundle = resolve("../Resources/app/probe");
let demoRunning = false;

async function demonstrate() {
  if (demoRunning || exiting || mode !== "manual") return;
  demoRunning = true;
  try {
    const core: typeof import("../demo") = await import(pathToFileURL(resolve(bundle, "demo.js")).href);
    const lines = await core.demonstrate();
    if (!exiting) await Utils.showMessageBox({
      title: "Arc · 合成会议演示", message: lines.join("\n"), buttons: ["关闭"],
    });
  } catch {
    if (!exiting) await Utils.showMessageBox({ type: "error", message: "合成演示未完成，未创建日程。" });
  } finally { demoRunning = false; }
}

async function main() {
  if (tray && (!tray.ptr || !GlobalShortcut.register(key, () => { report("shortcut"); show(); })))
    throw Error("tray or shortcut");
  tray?.setMenu([
    { type: "normal", label: "打开 Arc", action: "open" },
    ...(mode === "manual" ? [{ type: "normal" as const, label: "演示会议草稿（合成）", action: "demo" }] : []),
    { type: "normal", label: "退出实验", action: "quit" },
  ]);
  tray?.on("tray-clicked", event => {
    const { action } = (event as {data: {action: string}}).data;
    if (action === "open" || action === "quit") report("tray-" + action);
    if (action === "open") show();
    if (action === "demo") void demonstrate();
    if (action === "quit") void quit();
  });
  if (mode !== "tray" && mode !== "manual") {
    const mod: typeof import("../experiments/phase0") = await import(pathToFileURL(resolve(bundle, "phase0.js")).href);
    const db = out ? resolve(out, "../synthetic.sqlite") : ":memory:";
    runtime = mod.startRuntime(db);
    if (mode === "save" || mode === "restore") await runtime.verify(mode);
    else await runtime.mount("minimal").fiber;
  }
  if (mode === "child") {
    report("child");
    show();
    await pause();
    panel?.close();
    await Bun.sleep(350);
    return quit();
  }
  report("ready", { mode, bun: Bun.version, key: GlobalShortcut.isRegistered(key) });
  if (!out) return;
  const remind = () => report("reminder");
  timer = setTimeout(remind, Number(process.env.ARC_LAB_DURATION) || hold);
  if (mode === "restore") {
    const text = await Bun.file(resolve(bundle, "manifests.json")).text();
    await runtime!.exercise(text, report, hold);
  } else if (mode === "panel" || mode === "overlay") {
    clearTimeout(timer);
    if (mode === "panel") pressTestKey();
    else show();
    await pause();
    panel?.hide();
    report("hidden");
    await pause();
    if (mode === "panel") pressTestKey();
    else show();
    await pause();
    panel?.close();
    await pause();
    timer = setTimeout(remind, 250);
    report("after-close", { key: GlobalShortcut.isRegistered(key), tray: tray?.visible });
    await pause();
    if (!panel && mode === "panel") pressTestKey();
    else if (!panel) show();
    await pause();
    panel?.close();
    await pause();
  } else {
    await Bun.sleep((Number(process.env.ARC_LAB_DURATION) || hold) + 500);
  }
  await quit();
}

main().catch(error => {
  report("error", { reason: String(error) });
  void quit();
});

function pressTestKey() {
  if (key !== "F24" || !GlobalShortcut.isRegistered(key)) throw Error("test key unavailable");
  const user = dlopen("user32.dll", {
    keybd_event: { args: ["u8", "u8", "u32", "u64"], returns: "void" },
  });
  report("keypress");
  user.symbols.keybd_event(0x87, 0, 0, 0);
  user.symbols.keybd_event(0x87, 0, 2, 0);
  user.close();
}
