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

点击右下角胶囊展开主面板，按 **Ctrl + Alt + F9** 在鼠标附近提问。Esc 收起面板，预览时先退回编辑。托盘菜单可隐藏胶囊、开关截图插件或运行合成会议演示。选择“退出 Arc”释放快捷键。模型配置、截图范围和对话保留见 [Phase 2](phase2.md)。

## 两个入口共用的交互

| 入口 | 展示什么 | 用户怎样切换 |
| --- | --- | --- |
| 右下角胶囊 | 只展示 Arc 标记和回答状态，不显示问题正文 | 点击展开主面板，收起后回到工作区右下角 |
| 主面板 | 最近八轮问答、选区、后台处理开关和工具 | 用顶部加号开始新对话，向下箭头收起 |
| 鼠标旁快捷框 | 优先展示输入和工具，核对发送范围或阅读回答时加高 | 展开按钮转入主面板，保留草稿、题图与在途请求 |
| 主动搭话预览 | 从胶囊原地展开一条本地示例 | 右键胶囊或点托盘「预览主动搭话气泡」，点「聊聊」打开同一会话 |

气泡不自动发送内容。鼠标移出且焦点离开后，12 秒无人操作就收起。点右上角关闭只收起本次，点「安静 30 分钟」暂停气泡，可在托盘提前结束安静时段。安静设置只在本次进程内生效，不影响手动提问。胶囊隐藏或模型作答时不显示预览。真实主动互动的触发条件、观察授权和用户画像仍在后续阶段。

外观借鉴 Apple 的[实时活动指南](https://developer.apple.com/cn/design/human-interface-guidelines/live-activities)与 [WWDC 设计讲解](https://developer.apple.com/videos/play/wwdc2023/10194/)。静止时只用小面积显示状态，只有回答中才播放节奏动画。主面板从右下角展开，快捷框从鼠标所在一侧出现。系统要求减少动态效果时直接切换。未来桌宠渲染器可以替换胶囊外观，现阶段未引入 Live2D。

## 清晰度和动效

[启动入口](../src/desktop/dpi.ts)在创建托盘前设置 Windows [按显示器感知 DPI](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setprocessdpiawarenesscontext)。窗口和点击区域按物理像素计算，页面用 WebView2 的实际像素比换算高度，保留系统的文字大小设置。字体采用随包附带的 [Noto Sans SC 可变字体](https://fontsource.org/fonts/noto-sans-sc)，由[宿主](../src/desktop/fonts.ts)按需装入本地分片。许可证随包放在 `Resources/app/fonts/LICENSE`。无需联网取字，字库未覆盖的符号仍由系统补齐。

[展开和收起](../src/desktop/motion.ts)参考 Apple 的[弹簧动画讲解](https://developer.apple.com/videos/play/wwdc2023/10158/)。主面板固定右下角，原生裁剪与页面显示共用一个高度，切换方向时保留位置和速度。快捷框按最大阅读高度选边，进入确认、退回编辑或回填截图时沿同一侧伸缩。快速收起再唤起时，旧的收起回调不能关闭新面板。

## 运行边界

[宿主](../src/desktop/index.ts)负责托盘、窗口和全局快捷键。[胶囊](../src/desktop/dock.ts)独立于交互窗口。主面板和快捷框共享编辑器，避免重复提交。[窗口布局](../src/desktop/layout.ts)按工作区、光标位置和显示缩放决定弹出方向。[截图工具](../src/plugins/screenshot.ts)由 Cordis 管理装卸，停用时撤销在途选区。会议演示从独立的打包文件按需加载。

Windows 面板在 DOM 就绪和重开时，将焦点交给当前前台窗口的 WebView2 容器，再聚焦输入框。[平台实现](../src/desktop/focus.ts)针对 Electrobun 1.18.1 和 Windows x64。升级宿主后要复核首次唤起、窗口重建和键盘输入。

## 后续设计

桌宠的人格与行为由 Arc 提供，渲染插件接收动作与必要状态。关闭桌宠不影响已确认的提醒。屏幕观察需独立授权，见[权限边界](trust.md)。

按 D05 和 D11，10～30 MB 级待机是目标。留到 Phase 5 在同等功能下比较纯托盘、交互、观察、桌宠与推理的开销，再判断是否需要独立常驻宿主。
