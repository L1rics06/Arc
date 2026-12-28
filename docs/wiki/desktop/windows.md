# Windows 桌面入口

> **版本说明**　单次看屏与后台观察属于开发版，尚未包含在公开主分支。本文也介绍了这些功能的设计与限制。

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

点击右下角胶囊展开主面板，按 **Ctrl + Alt + F9** 在鼠标附近提问。Esc 收起面板，预览时先退回编辑。托盘菜单可隐藏胶囊、开关截图插件或运行合成会议演示，并显示后台观察状态，开启时可点「正在观察 · 停止后台观察」。选择“退出 Arc”释放快捷键。模型配置、截图范围和对话保留见 [Phase 2](../phases/phase2.md)。

在[截图工具栏](plugins.md)点「完成」或按 Enter 将选区放回聊天框。聊天框内按 Enter 直接发送，Shift + Enter 换行。写好问题后可点「仅本轮」或「前文」查看范围、排除文字历史。

## 两个入口共用的交互

| 入口 | 展示什么 | 用户怎样切换 |
| --- | --- | --- |
| 胶囊 | 展示当前模型图标、Arc 名称或回答状态，不显示问题正文 | 单击展开，拖动换位置，收起后回到拖动位置 |
| 主面板 | 最近八轮问答、选区、设置入口和工具 | 用顶部加号开始新对话，向下箭头收起 |
| 鼠标旁快捷框 | 优先展示输入和工具，核对发送范围或阅读回答时加高 | 展开按钮转入主面板，保留草稿、题图与在途请求 |
| 主动搭话预览 | 从胶囊原地展开一条本地示例 | 右键胶囊或点托盘「预览主动搭话气泡」，点「聊聊」打开同一会话 |

气泡不自动发送内容。鼠标移出且焦点离开后，12 秒无人操作就收起。点右上角关闭只收起本次，点「安静 30 分钟」暂停气泡，可在托盘提前结束安静时段。安静设置只在本次进程内生效，不影响手动提问。胶囊隐藏或模型作答时不显示预览。真实主动互动的触发条件和用户画像仍在后续阶段；后台观察的首版授权已在「设置 → 记忆」提供，见 [Phase 2](../phases/phase2.md#screen-observe)。

按住胶囊或标题栏拖动，移动达到 4 个 CSS 像素后松手不会触发点击。拖动主面板后，胶囊会停在面板右下角。位置仅保留到退出 Arc，可从托盘选择「移回右下角」。快捷框独立移动，再按快捷键跟随鼠标。

胶囊、主动搭话、主面板与快捷框按[型号匹配](https://github.com/L1rics06/Arc/blob/main/src/desktop/model-icon.ts)同一套本地 SVG，支持 DeepSeek、GLM、GPT、Claude、Gemini、通义千问等 19 个系列。无法识别时显示 Arc 光球。图标来自 [Lobe Icons](https://github.com/lobehub/lobe-icons)，随包附带 [MIT 许可](https://github.com/L1rics06/Arc/blob/main/licenses/lobe-icons.txt)。图标匹配不会调用服务，也不代表已接入该系列的模型接口。

外观借鉴 Apple 的[实时活动指南](https://developer.apple.com/cn/design/human-interface-guidelines/live-activities)与 [WWDC 设计讲解](https://developer.apple.com/videos/play/wwdc2023/10194/)。静止时只用小面积显示状态，只有回答中才播放节奏动画。主面板从胶囊当前位置展开，快捷框从鼠标所在一侧出现。系统要求减少动态效果时直接切换。未来桌宠渲染器可以替换胶囊外观，现阶段未引入 Live2D。

<a id="settings"></a>
## 设置

点主面板或快捷框顶部的齿轮，也可以从托盘选择「设置」。快捷框会先展开为主面板。点左上角返回或按 Esc 回到对话，保留输入和附件。

| 分区 | 当前选项 | 生效方式 |
| --- | --- | --- |
| 通用 | 关窗后继续回答、显示桌面胶囊、查看唤起快捷键 | 开关即时生效。隐藏胶囊后仍可用快捷键和托盘 |
| 模型 | 选择本机已配置的型号、配置 DeepSeek 密钥 | 回答期间不可切换。有历史时需确认开始新对话。切换后保留未发送的草稿和附件 |
| 能力 | 截图与标注、单次看屏 | 启停对应的 Cordis 工具。截图开关由托盘和两个输入入口同步；看屏开关默认开启，只在设置页启停，停用即撤销在途请求。开关不授予后台观察权限 |
| 记忆 | 同意后台观察、指定一个前台应用的进程名、选择 1 / 5 / 15 分钟间隔 | 每次启动都需重新开启。授权范围是这一个应用、点开始时的当前模型和本次进程，切换模型即停止；记录可逐条删除或两步确认清空，托盘可随时停止观察 |

窗口将操作交给[宿主](https://github.com/L1rics06/Arc/blob/main/src/desktop/index.ts)。[设置定义](https://github.com/L1rics06/Arc/blob/main/src/desktop/settings.ts)管理已注册的开关、模型目录和偏好存储，[页面](https://github.com/L1rics06/Arc/blob/main/src/desktop/settings-view.ts)只接收展示字段及状态。新增开关时提供稳定标识、分组、图标、标题、说明、读取函数与应用函数。宿主启动时按保存值恢复对应服务。工具开关和实际可用性分开，异步挂载期间先保存用户的选择，激活后再显示工具按钮。

偏好写入当前 Windows 用户的 `%LOCALAPPDATA%\Arc\settings.json`，仅含版本、模型预设标识和开关值。密钥、对话、截图、胶囊位置和安静时段不写入该文件。写入失败时页面提示本次更改只在当前运行期间生效。

## 清晰度和动效

[启动入口](https://github.com/L1rics06/Arc/blob/main/src/desktop/dpi.ts)在创建托盘前设置 Windows [按显示器感知 DPI](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setprocessdpiawarenesscontext)。窗口和点击区域按物理像素计算，页面用 WebView2 的实际像素比换算高度，保留系统的文字大小设置。字体采用随包附带的 [Noto Sans SC 可变字体](https://fontsource.org/fonts/noto-sans-sc)，由[宿主](https://github.com/L1rics06/Arc/blob/main/src/desktop/fonts.ts)按需装入本地分片。许可证随包放在 `Resources/app/fonts/LICENSE`。无需联网取字，字库未覆盖的符号仍由系统补齐。

[展开和收起](https://github.com/L1rics06/Arc/blob/main/src/desktop/motion.ts)参考 Apple 的[弹簧动画讲解](https://developer.apple.com/videos/play/wwdc2023/10158/)。[可见轮廓](https://github.com/L1rics06/Arc/blob/main/src/desktop/outline.ts)和原生窗口共用同一组物理坐标。原生区域在圆角留出混色空间，WebView2 负责抗锯齿，胶囊的悬停、按下和静止背景共用轮廓。切换方向时保留位置和速度。快捷框按最大阅读高度选边，拖到工作区边缘后重新选边。快速收起再唤起时，旧的收起回调不能关闭新面板。

展开前宿主先为目标布局预留完整窗口，页面在其中画出过渡轮廓。快捷框缩小时等动画结束再释放多余的点击范围。宿主忽略旧动画的结束通知，避免中间高度残留在标题栏上方。

## 运行边界

[宿主](https://github.com/L1rics06/Arc/blob/main/src/desktop/index.ts)负责托盘、窗口和全局快捷键。[胶囊](https://github.com/L1rics06/Arc/blob/main/src/desktop/dock.ts)独立于交互窗口。主面板和快捷框共享编辑器，避免重复提交。[窗口布局](https://github.com/L1rics06/Arc/blob/main/src/desktop/layout.ts)按工作区、光标位置和显示缩放决定弹出方向。[截图工具](https://github.com/L1rics06/Arc/blob/main/src/plugins/screenshot.ts)由 Cordis 管理装卸，停用时撤销在途选区。单次看屏由`屏幕运行时`管理，宿主经 `withHiddenPanel` 在截屏前后隐藏并恢复面板与胶囊。后台观察由`观察调度`与`控制器`管理，发送前和提交前各核验一次前台来源，停止或重启后丢弃迟到的分析结果。会议演示从独立的打包文件按需加载。

Windows 面板在 DOM 就绪和重开时，将焦点交给当前前台窗口的 WebView2 容器，再聚焦输入框。[平台实现](https://github.com/L1rics06/Arc/blob/main/src/desktop/focus.ts)针对 Electrobun 1.18.1 和 Windows x64。升级宿主后要复核首次唤起、窗口重建和键盘输入。

首次展开时创建编辑器，之后收起会隐藏它，退出 Arc 时释放。这样避开了 Windows 销毁容器与宿主异步移除 WebView 的竞态，代价是使用后待机仍保留一个隐藏的编辑器。收起时仍会清除未发送图片和确认状态，按「关窗继续」设置决定是否中断请求。单纯切换入口会保留选区和草稿。

## 后续设计

桌宠的人格与行为由 Arc 提供，渲染插件接收动作与必要状态。关闭桌宠不影响已确认的提醒。屏幕观察需独立授权，见[权限边界](../core/trust.md)。

按 D05 和 D11，10～30 MB 级待机是目标。留到 Phase 5 在同等功能下比较纯托盘、交互、观察、桌宠与推理的开销，再判断是否需要独立常驻宿主。
