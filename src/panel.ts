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
<p>Ctrl + Alt + F9 唤起　·　仅测试焦点，关闭后清空输入</p>
<script>
const field = document.querySelector("input");
if (${restored}) field.value = "x";
window.probe = () => {
  field.blur(); window.focus(); field.focus();
  if (!${probe}) return;
  function send(value) {
    window.__electrobunEventBridge.postMessage(JSON.stringify({
      id:"webviewEvent", type:"message",
      payload:{id:window.__electrobunWebviewId,eventName:"host-message",detail:JSON.stringify(value)}
    }));
  }
  if (!document.hasFocus() && document.activeElement === field) {
    const old = field.value;
    field.setSelectionRange(old.length, old.length);
    document.execCommand("insertText", false, "x");
    if (field.value === old+"x") send("dom-only");
    field.value = old;
  }
  send(document.hasFocus() ? "focused" : "blurred");
  const before = field.value;
  let attempts = 0;
  function check() {
    if (document.hasFocus() && document.activeElement === field) {
      field.setSelectionRange(before.length,before.length);
      document.execCommand("insertText",false,"x");
      if (field.value === before+"x") {
        send(before === "x" ? "restored" : "input");
        field.value = "x";
        return;
      }
    }
    if (++attempts < 120) requestAnimationFrame(check);
  }
  check();
};
window.addEventListener("load",window.probe);
</script></html>`;
}
