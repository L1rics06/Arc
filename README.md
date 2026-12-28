# Arc

Arc 是一个常驻 Windows 桌面的 AI 陪伴助手。按 **Ctrl + Alt + F9** 在鼠标旁提问，稍后点开桌面右下角的胶囊，接着聊。

[Arc Wiki](https://l1rics06.github.io/Arc/) · [参与开发](docs/wiki/project/contributing.md) · [程序结构](docs/wiki/core/architecture.md) · [开发路线](docs/wiki/project/roadmap.md)

看风景照时，你可以框选两张照片，问 Arc「为什么右边的山看起来更近？」等你拿起手机想自己试试，打开主面板，直接问「那用手机怎么拍？」

![Arc 界面示例，左侧为桌面胶囊、快捷提问框和主动搭话预览，右侧为接着讨论拍照技巧的主面板](assets/arc-desktop.png)

## 为什么做 Arc

**和 Arc 相处得越久，你需要重复解释的事情就应该越少。** 现在，快捷框和主面板共用一段对话。我们希望以后点开桌宠，也能遇到同一个 Arc。它能记住你认可的做法，从你的纠正中慢慢学会怎样帮忙。

比如，你说「这次是帮朋友挑镜头」，这条信息只该影响这次推荐。你说「以后讲摄影，先拿手机举例」，这才是一条值得记住的偏好。我们希望你随时能看到 Arc 记住了什么，改掉它，或者让它忘记。

陪伴也要留出安静的时间。图中的主动搭话气泡是交互预览。什么时候可以主动开口、哪些工具可以使用，都应由你决定。

<a id="windows"></a>
## 在 Windows 上试用

准备 Windows x64、PowerShell 7 和 Bun 1.3.14。在仓库根目录运行以下命令，首次构建会下载 Electrobun 组件。

```powershell
bun install --frozen-lockfile
bun run build
./scripts/unpack.ps1
Start-Process -FilePath ./.lab/release/Arc/bin/launcher.exe -WorkingDirectory ./.lab/release/Arc/bin -WindowStyle Hidden
```

1. 点开右下角的胶囊，在「设置 → 模型」选择已配置的模型，或点「配置 DeepSeek 密钥」。截图问答需要支持图片的模型。
2. 按 **Ctrl + Alt + F9** 唤起快捷框。点「截图」框选画面，可以标注或遮挡，再点「完成」把选区放回输入框。
3. 输入问题，按 **Enter** 发送。按 **Esc** 收起面板，稍后点开胶囊继续聊。

## 哪些内容会发给模型

在聊天框按 **Enter**，Arc 会把问题和附上的选区发给当前模型，默认带上最近的文字对话，最多八轮。发送前，点「仅本轮」或「前文」可以核对服务地址与内容，也可以排除前文。

手动截图只随本轮问题发送，追问时不会自动重发，也不会因此开启后台观察。退出 Arc 会清空本机会话，已发给模型服务的内容由该服务按其数据政策处理。

## 跑一次离线演示

安装依赖后，无需配置模型密钥。运行 `bun run demo`，查看会议插件怎样获得授权、生成草稿、停止监听并切换版本。运行 `bun run demo:data`，查看会议改期后怎样恢复正确的提醒。两个演示都使用合成数据。

更多内容见 [Wiki 源文档](docs/wiki/README.md)。可以从[产品场景](docs/wiki/project/product.md)开始，或选一道[交互场景题](docs/wiki/cases/interface-review.md)参与讨论。
