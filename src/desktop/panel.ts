// 不记录输入。只在自动试验里插入固定字符，检查焦点和草稿。
export function html(probe: boolean, restored: boolean) {
  return `<!doctype html><html lang="zh-CN"><meta charset="UTF-8">
<style>
body{margin:26px;background:#152124;color:#f4f5ee;font:14px "Microsoft YaHei",sans-serif}
header{display:flex;align-items:center;justify-content:space-between;margin-bottom:18px}
strong{font:600 23px "Segoe UI"} span{color:#93dfbe;font-size:13px}
input{background:#203235;border:1px solid #526a67;border-radius:10px;padding:14px;
box-sizing:border-box;width:100%;font:16px "Microsoft YaHei";color:inherit}
input:focus{outline:2px solid #93dfbe}p{color:#b0c4bf;font-size:12px}
</style>
<header><strong>Arc</strong><span>●　面板测试</span></header>
<input autofocus placeholder="试试输入文字" aria-label="测试输入" autocomplete="off">
<p>${probe ? "正在验证键盘焦点，请勿操作。测试结束后自动关闭。" : "Ctrl + Alt + F9 唤起　·　仅测试焦点，关闭后清空输入"}</p>
<script>
const field = document.querySelector("input");
if (${restored}) field.value = "x";
let active;
window.activateField = generation => {
  field.focus();
  if (!${probe}) return;
  active?.abort();
  active = new AbortController();
  const {signal} = active;
  const send = name => window.__electrobunEventBridge.postMessage(JSON.stringify({
    id:"webviewEvent", type:"message",
    payload:{id:window.__electrobunWebviewId,eventName:"host-message",detail:JSON.stringify(name+"-"+generation)}
  }));
  const focused = () => document.hasFocus() && document.activeElement === field;
  const before = field.value;
  field.setSelectionRange(before.length, before.length);
  let pressed = false;
  field.addEventListener("keydown", e => {
    pressed = e.isTrusted && e.code === "KeyX" && focused();
  }, {signal});
  field.addEventListener("input", e => {
    if (pressed && e.isTrusted && focused() && field.value === before+"x") {
      send(before === "x" ? "restored" : "input");
      field.value = "x";
      active.abort();
    }
  }, {signal});
  if (focused()) send("armed");
  else window.addEventListener("focus", () => {
    field.focus();
    if (focused()) send("armed");
  }, {once:true,signal});
};
</script></html>`;
}
