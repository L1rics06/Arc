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

点击右下角胶囊展开主面板，按 **Ctrl + Alt + F9** 在鼠标附近提问。Esc 收起面板，预览时先退回编辑。托盘菜单可隐藏胶囊、开关截图插件或运行合成会议演示，并显示后台观察状态，开启时可点「正在观察 · 停止后台观察」。选择“退出 Arc”释放快捷键。模型配置、截图范围和对话保留见 [Phase 2](../phases/phase2.md)。

<a id="quick-capture"></a>
**快捷截图**　按 **Ctrl + Alt + S** 或在托盘点「截图提问」，拖动框选。松手后选区旁出现工具栏，可以标注、遮挡或调整选区。点「完成」、按 Enter 或在默认移动模式下双击选区，快捷框才会在指针旁展开并聚焦输入。输入问题后再按 Enter 发送，留空发送则让 Arc 解释图片。按 Esc 或右键取消截图。可在「设置 → 通用」分别录制快捷键。停用「截图与标注」会释放截图键。

在[截图工具栏](plugins.md)点「完成」或按 Enter 将选区放回聊天框。聊天框内按 Enter 直接发送，Shift + Enter 换行。发送前可点眼睛图标查看范围。

## 两个入口共用的交互

| 入口 | 展示什么 | 用户怎样切换 |
| --- | --- | --- |
| 胶囊 | 展示当前模型图标、Arc 名称或回答状态，不显示问题正文 | 单击展开，拖动换位置，收起后回到拖动位置 |
| 主面板 | 最近八轮问答、选区、设置入口和工具 | 用顶部加号开始新对话，向下箭头收起 |
| 鼠标旁快捷框 | 优先展示输入和附件入口，核对发送范围或阅读回答时加高 | 展开按钮转入主面板，保留草稿、题图与在途请求 |
| 主动搭话预览 | 从胶囊原地展开一条本地示例 | 右键胶囊或点托盘「预览主动搭话气泡」，点「聊聊」打开同一会话 |

气泡不自动发送内容。鼠标移出且焦点离开后，12 秒无人操作就收起。点右上角关闭只收起本次，点「安静 30 分钟」暂停气泡，可在托盘提前结束安静时段。安静设置只在本次进程内生效，不影响手动提问。胶囊隐藏或模型作答时不显示预览。真实主动互动的触发条件和用户画像仍在后续阶段；后台观察需先启用「窥屏」插件，再到「设置 → 记忆」授权，见 [Phase 2](../phases/phase2.md#screen-observe)。

主面板和快捷框都用输入框左下角的「＋」添加截图。停用截图后加号随之隐藏。看屏和查资料由 Arc 按需提议，采集整屏、发送整屏图片和外发检索词分别确认。GLM 预设和 `deepseek-flash` 支持原生工具提议，其他连接仍可用「查论文」等明确请求。

按住胶囊或标题栏拖动，移动达到 4 个 CSS 像素后松手不会触发点击。拖动主面板后，胶囊会停在面板右下角。位置仅保留到退出 Arc，可从托盘选择「移回右下角」。快捷框独立移动，再按快捷键跟随鼠标。

胶囊、主动搭话、主面板与快捷框按[型号匹配](https://github.com/L1rics06/Arc/blob/main/src/desktop/model-icon.ts)同一套本地 SVG，支持 DeepSeek、GLM、GPT、Claude、Gemini、通义千问等 19 个系列。无法识别时显示 Arc 光球。图标来自 [Lobe Icons](https://github.com/lobehub/lobe-icons)，随包附带 [MIT 许可](https://github.com/L1rics06/Arc/blob/main/licenses/lobe-icons.txt)。图标匹配不会调用服务，也不代表已接入该系列的模型接口。

外观借鉴 Apple 的[实时活动指南](https://developer.apple.com/cn/design/human-interface-guidelines/live-activities)与 [WWDC 设计讲解](https://developer.apple.com/videos/play/wwdc2023/10194/)。静止时只用小面积显示状态，只有回答中才播放节奏动画。主面板从胶囊当前位置展开，快捷框从鼠标所在一侧出现。系统要求减少动态效果时直接切换。未来桌宠渲染器可以替换胶囊外观，现阶段未引入 Live2D。

<a id="settings"></a>
## 对话和查资料

点加号新建对话，点时钟图标切回或删除其他对话。切换会停止当前回答，留下文字草稿，释放图片。切回旧对话时需要先选回原模型。重开后自动恢复上次选中的对话。新开空白对话再退出，下次也从空白开始。眼睛图标可查看普通问答的发送预览。

完整问答原文和引用来源明文保存在当前用户的 `%LOCALAPPDATA%\Arc\conversations.sqlite`，保留到手动删除。先点加号，再从时钟列表里选择原对话，点「删除」并确认。未发送草稿、截图和粘贴附件、工具批准、未完成的回答都不会在重启后恢复。存储异常时聊天区会提示，未保存的内容只在当前进程保留。

支持标题、列表、代码、引用、表格及图片。行内公式用 `$x^2$` 或 `\(x^2\)`，独立公式用 `$$x^2$$` 或 `\[x^2\]`。正文中的内嵌位图随原文保存。远程 HTTPS 图片先显示域名，点击加载才会访问该网站。原始 HTML 按文字显示。

比如先问「什么是自注意力？」，再问「有哪些论文能支持这个说法？」。Arc 可以结合前文提出检索词。核对并编辑关键词，确认后才发送给搜索服务。默认使用 OpenAlex 论文检索，英文关键词通常更便于匹配。启动前设置环境变量 `TAVILY_API_KEY` 可使用 Tavily 网页检索。搜索服务只收到检索词，当前模型收到问题、当前对话选取的文字和结果摘要、标题及链接。可点击来源核实原文。

## 设置

主面板、快捷框和托盘各自都能直接打开独立设置窗口。按 Esc 关闭设置。在「外观」切换深色「夜幕」与浅色「纸页」，同步应用于胶囊、聊天与设置窗口。「助手运行」调整回答方式、参考轮数、输出上限和超时，「性格与语气」修改表达偏好。运行参数随本机偏好保存。

设置分区如下。

| 分区 | 当前选项 | 生效方式 |
| --- | --- | --- |
| 通用 | 关窗后继续回答、显示桌面胶囊、分别修改唤起和截图快捷键 | 开关即时生效。隐藏胶囊后仍可用快捷键和托盘 |
| API 设置 | 保存、启用、更换密钥或移除一条自定义连接 | 使用 OpenAI Chat Completions 或 Anthropic Messages。环回地址可免密，远程只允许 HTTPS。详见[模型接入](../phases/phase2.md#custom-api) |
| 模型 | 选择本机已配置的型号、配置 DeepSeek 密钥 | 回答期间不可切换。有历史时需确认开始新对话。切换后保留未发送的草稿和附件 |
| [插件开关](plugins.md#switches) | 截图与标注、单次看屏、窥屏、当前外观 | 截图开关与托盘同步。窥屏默认关闭，停用立即停止观察，保留历史。当前外观灰显，只能到「外观」中切换 |
| 记忆 | 同意后台观察、选择 1 / 5 / 15 分钟间隔 | 每次启动都需重新开启。授权范围是主显示器画面（Arc 自己的窗口被遮住）、点开始时的当前模型和本次进程，切换模型即停止；记录可逐条删除或两步确认清空，托盘可随时停止观察 |

窗口将操作交给[宿主](https://github.com/L1rics06/Arc/blob/main/src/desktop/index.ts)。[设置定义](https://github.com/L1rics06/Arc/blob/main/src/desktop/settings.ts)管理已注册的开关、模型目录和偏好存储，[页面](https://github.com/L1rics06/Arc/blob/main/src/desktop/settings-view.ts)只接收展示字段及状态。可选项提供读取和应用函数，必选项只展示当前绑定。宿主启动时按保存值恢复对应服务。工具开关和实际可用性分开，异步挂载期间先保存用户的选择，激活后再显示工具按钮。

**性格与语气**　在「性格与语气」里填写最多 240 个字符，例如「沉稳，少用感叹号，偶尔来点冷幽默」。点保存后，快捷框和主面板从下一轮起共用这个设定。点「恢复默认」重新使用温和、机灵、有分寸的 Arc。日常默认简答，需要完整方案时可以直接说「展开讲」。

性格描述明文保存在本机，随聊天系统提示词发给当前模型，切换模型后继续使用。发送预览可核对全文。新建对话会沿用人格。后台观察不带聊天人格，性格描述也不能授权工具。

**粘贴图片与唤起快捷键**　输入框里按 Ctrl + V 可以直接粘贴剪贴板里的图片，与手动选区共用本轮附件位；超限的图片先在本机等比缩小，宿主仍按截图的标准检查后才进入会话。「通用」里的「唤起快捷框」点击后按下新的组合键，Esc 取消，可恢复默认。组合被其他程序占用时注册失败，原快捷键继续可用。胶囊和面板都是工具窗口，展开与收起不再改变任务栏。

偏好写入当前 Windows 用户的 `%LOCALAPPDATA%\Arc\settings.json`，保存版本、外观标识、模型预设标识、自定义 API 的地址和非密钥参数、运行参数、快捷键、开关值和可选的性格描述。密钥、对话、截图、胶囊位置和安静时段不写入该文件。写入失败时页面提示本次更改只在当前运行期间生效。

## 清晰度和动效

[启动入口](https://github.com/L1rics06/Arc/blob/main/src/desktop/dpi.ts)在创建托盘前设置 Windows [按显示器感知 DPI](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setprocessdpiawarenesscontext)。窗口和点击区域按物理像素计算，页面用 WebView2 的实际像素比换算高度，保留系统的文字大小设置。字体采用随包附带的 [Noto Sans SC 可变字体](https://fontsource.org/fonts/noto-sans-sc)，由[宿主](https://github.com/L1rics06/Arc/blob/main/src/desktop/fonts.ts)按需装入本地分片。许可证随包放在 `Resources/app/fonts/LICENSE`。无需联网取字，字库未覆盖的符号仍由系统补齐。

[展开和收起](https://github.com/L1rics06/Arc/blob/main/src/desktop/motion.ts)参考 Apple 的[弹簧动画讲解](https://developer.apple.com/videos/play/wwdc2023/10158/)。[可见轮廓](https://github.com/L1rics06/Arc/blob/main/src/desktop/outline.ts)和原生窗口共用同一组物理坐标。原生区域在圆角留出混色空间，WebView2 负责抗锯齿，胶囊的悬停、按下和静止背景共用轮廓。切换方向时保留位置和速度。快捷框按最大阅读高度选边，拖到工作区边缘后重新选边。快速收起再唤起时，旧的收起回调不能关闭新面板。

展开前宿主先为目标布局预留完整窗口，页面在其中画出过渡轮廓。快捷框缩小时等动画结束再释放多余的点击范围。宿主忽略旧动画的结束通知，避免中间高度残留在标题栏上方。

## 运行边界

[宿主](https://github.com/L1rics06/Arc/blob/main/src/desktop/index.ts)负责托盘、窗口和全局快捷键。[胶囊](https://github.com/L1rics06/Arc/blob/main/src/desktop/dock.ts)独立于交互窗口。主面板和快捷框共享编辑器，避免重复提交。[窗口布局](https://github.com/L1rics06/Arc/blob/main/src/desktop/layout.ts)按工作区、光标位置和显示缩放决定弹出方向。[截图工具](https://github.com/L1rics06/Arc/blob/main/src/plugins/screenshot.ts)由 Cordis 管理装卸，停用时撤销在途选区。单次看屏由`屏幕运行时`管理，宿主经 `withHiddenPanel` 在截屏前后隐藏并恢复面板与胶囊。后台观察由`观察调度`与`控制器`管理，发送前和提交前各确认一次仍在交互桌面，停止或重启后丢弃迟到的分析结果。会议演示从独立的打包文件按需加载。

Windows 面板在 DOM 就绪和重开时，将焦点交给当前前台窗口的 WebView2 容器，再聚焦输入框。[平台实现](https://github.com/L1rics06/Arc/blob/main/src/desktop/focus.ts)针对 Electrobun 1.18.1 和 Windows x64。升级宿主后要复核首次唤起、窗口重建和键盘输入。

首次展开时创建编辑器，之后收起会隐藏它，退出 Arc 时释放。这样避开了 Windows 销毁容器与宿主异步移除 WebView 的竞态，代价是使用后待机仍保留一个隐藏的编辑器。收起时仍会清除未发送图片和确认状态，按「关窗继续」设置决定是否中断请求。单纯切换入口会保留选区和草稿。

## 后续设计

桌宠的人格与行为由 Arc 提供，渲染插件接收动作与必要状态。关闭桌宠不影响已确认的提醒。屏幕观察需独立授权，见[权限边界](../core/trust.md)。

按 D05 和 D11，10～30 MB 级待机是目标。留到 Phase 5 在同等功能下比较纯托盘、交互、观察、桌宠与推理的开销，再判断是否需要独立常驻宿主。
