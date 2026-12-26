[Arc 首页](../README.md) / 桌面架构

# Windows 桌面入口

> 已确认 TS 为主、少量 Rust、Cordis、可替换桌宠和低占用目标。下述宿主组合未定版。此前已删除原型的数字不适用。

<a id="run"></a>
## 在 Windows 上试用

在 Windows x64 上使用 PowerShell 7 和 Bun 1.3.14，从仓库根目录运行。首次构建需要下载 Electrobun 发布资源。

```powershell
bun install --frozen-lockfile
bun run build
./scripts/unpack.ps1
Start-Process -FilePath ./.lab/release/Arc/bin/launcher.exe -WorkingDirectory ./.lab/release/Arc/bin -WindowStyle Hidden
```

按 **Ctrl + Alt + F9** 打开面板，直接输入即可。托盘菜单里可以单独运行“演示会议草稿（合成）”。选择“退出 Arc”关闭程序并释放快捷键。

## 运行边界

[宿主](../src/desktop/index.ts)负责托盘、窗口和全局快捷键。关闭窗口会清空输入，托盘继续运行。当前面板不会提交文本。会议演示从独立的打包文件按需加载。

Windows 面板在 DOM 就绪和重开时，将焦点交给当前前台窗口的 WebView2 容器，再聚焦输入框。[平台实现](../src/desktop/focus.ts)针对 Electrobun 1.18.1 和 Windows x64。升级宿主后要复核首次唤起、窗口重建和键盘输入。

## 后续设计

桌宠的人格与行为由 Arc 提供，渲染插件接收动作与必要状态。关闭桌宠不影响已确认的提醒。屏幕观察需独立授权，见[权限边界](trust.md)。

按 D05 和 D11，10～30 MB 级待机是目标。留到 Phase 5 在同等功能下比较纯托盘、交互、观察、桌宠与推理的开销，再判断是否需要独立常驻宿主。
