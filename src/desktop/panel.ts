export const html = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8">
    <style>
      body {
        margin: 26px;
        background: #152124;
        color: #f4f5ee;
        font: 14px "Microsoft YaHei", sans-serif;
      }

      header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 18px;
      }

      strong {
        font: 600 23px "Segoe UI";
      }

      span {
        color: #93dfbe;
        font-size: 13px;
      }

      input {
        background: #203235;
        border: 1px solid #526a67;
        border-radius: 10px;
        padding: 14px;
        box-sizing: border-box;
        width: 100%;
        font: 16px "Microsoft YaHei";
        color: inherit;
      }

      input:focus {
        outline: 2px solid #93dfbe;
      }

      p {
        color: #b0c4bf;
        font-size: 12px;
      }
    </style>
  </head>

  <body>
    <header>
      <strong>Arc</strong>
      <span>●　快捷面板</span>
    </header>

    <input autofocus placeholder="试试输入文字" aria-label="输入文本" autocomplete="off">
    <p>Ctrl + Alt + F9 唤起　·　尚未连接模型，关闭后清空输入</p>
  </body>
</html>`;
