[Arc 首页](../README.md) / 桌面架构

# 技术选型、桌宠与极低占用

> 已确认 TS 为主、少量 Rust、Cordis、可替换桌宠和低占用目标。下述宿主组合未定版。此前已删除原型的数字不适用。

<a id="run"></a>
## 在 Windows 上试用

在 Windows x64 上使用 PowerShell 7 和 Bun 1.3.14，从仓库根目录运行。首次构建需要下载 Electrobun 发布资源。

```powershell
bun install --frozen-lockfile
bun run build
./scripts/unpack.ps1
Start-Process -FilePath ./.lab/release/ArcLab/bin/launcher.exe -WorkingDirectory ./.lab/release/ArcLab/bin -WindowStyle Hidden
```

按 **Ctrl + Alt + F9** 打开面板，直接输入即可。托盘菜单里可以单独运行“演示会议草稿（合成）”。选择“退出实验”关闭程序并释放快捷键。手动试用和待机测量会争用同一个快捷键，请分开运行。

## 当前宿主

[Phase 0 实验](phase0.md)显示，剥离聚合入口的图形库后仍有较高基础开销。按 D11，Rust 待机仅保留实验候选，Phase 5 再决定常驻方案。

Windows 面板在第一次 DOM 就绪和隐藏后重开时，向当前前台窗口内的 WebView2 容器交付焦点。适配针对 Electrobun 1.18.1 与 Windows x64，见[平台实现](../src/desktop/focus.ts)。更换宿主或 WebView2 版本后需要重新验证原生子窗口层级。不会向其他前台应用发送文本。

## 选择顺序

| 候选 | 核心路径 | 主要代价或未知项 |
| --- | --- | --- |
| Electrobun + Bun + Cordis | 用 Bun 主进程承载 TS 插件，Windows 面板按需使用 WebView2 | 发布态插件依赖、透明窗口、UI 释放、宿主基础开销需验证 |
| 上述组合加 Rust 待机宿主 | Rust 保留托盘、快捷键和下一次唤醒，退出完整运行环境 | 冷启动、控制权交接、恢复和故障处理成本 |
| Tauri + TS + 独立 JS 运行时 | Rust 管理桌面，JS 进程运行 Cordis | 跨进程边界更多，打包与调试复杂 |
| Electron + Node.js | 直接复用 Node 生态和成熟桌面接口 | 需要重新评估浏览器分发和常驻成本 |
| 自研原生宿主 + JS 运行时 | 更精细控制平台接口和渲染 | 桌面能力长期维护成本高，暂作备选 |

版本选型时复核 [Electrobun 运行模型](https://docs.electrobun.dev/electrobun/guides/what-is-electrobun/)、[关闭最后一个窗口时的配置](https://docs.electrobun.dev/electrobun/apis/cli/build-configuration/)、[Bun 的 SQLite 接口](https://bun.sh/docs/runtime/sqlite)、[Tauri 进程模型](https://v2.tauri.app/concept/process-model/)和 [Electron 进程模型](https://www.electronjs.org/docs/latest/tutorial/process-model)。框架宣传的体积与单机驻留成本需要分别测量。

## 状态与预算

用户目标为 10～30 MB 级待机占用。以下数字沿用讨论中的探索预算，只有待机量级是已确认的用户方向。为可复测，建议实验用 MiB，并同时给出十进制 MB。二者不可混写。

| 模式 | 必须保留 | 可以释放 | 探索预算 |
| --- | --- | --- | --- |
| 深度待机 | 托盘、唤起键、下次提醒和必要的唤醒条件 | JS 进程、UI、推理、OCR | 5～15 MiB，条件允许时 |
| 轻量后台 | Bun、Cordis 最小上下文、已声明事件和必要服务 | 全部 WebView、重型执行器 | 15～30 MiB，验证能否满足用户上限 |
| 交互 | 面板、当前任务、必要上下文 | 不相关视图与插件 | 80～150 MiB |
| 主动工作 | 任务所需能力和限时执行器 | 结束即释放中间资源 | 按任务报告峰值、耗时与回落 |
| 桌宠或观察常开 | 对应渲染器或授权观察源 | 主面板、无关模型 | 单独测增量，不计作纯待机达标 |

短时间可保留热面板，长时间空闲后优先销毁视图。只隐藏不视作释放。WebView 挂起属于尽力而为的优化，参考[微软性能指南](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/performance)。热唤起 100 ms、冷启动 800 ms 和待机 CPU 0.5% 均为实验目标，具体测量方式见[技术验证](validation.md)。

## 两阶段待机决策

先验证无窗口 Bun + Cordis。只有基础占用或 UI 回收无法达标时，再验证 Rust 独立待机。两者必须保留相同的最低服务，即托盘、唤起和已确认提醒。无提醒能力的空进程只能用作对照。

**交接协议提案**

1. 运行时检查未提交的草稿、正在执行的任务、近期提醒和阻止休眠的插件。无法安全保存时保持后台并显示原因。
2. 持久化检查点与下一次唤醒计划，附计划版本。宿主只得到唤醒时间、触发类型和不含用户正文的标识。
3. 确认待机方就绪且事件所有权交接成功后，完整运行时才能退出。交接失败时保持原进程。全局快捷键和投递动作由单一所有者管理。
4. 计时到期、用户交互或允许的系统事件触发恢复。重新读取任务状态，检查取消、时区变化及错过的任务。旧唤醒记录不能直接触发过期动作。
5. 用户彻底退出与深度待机属于不同语义。默认不更改开机启动，也不承诺关机、休眠或完全退出期间即时送达。恢复后按用户策略补发或展示遗漏项。

采用事件和单次计时唤醒，避免高频轮询。可参考 [Windows 等待计时器](https://learn.microsoft.com/en-us/windows/win32/sync/waitable-timer-objects)。需要长连接、实时 OCR 或持续渲染的插件须声明是否阻止休眠。

## 感知成本逐级增加

系统窗口事件 → 应用授权和去重 → 结构化上下文 → 必要时局部像素 → 本地 OCR → 获授权的模型理解。一次 3840 × 2160 的 RGBA 帧约 31.6 MiB，尚未计算任何复制或编码。原始帧应尽量留在短生命周期处理端，避免在主进程、渲染器、模型请求间往返复制。

## 陪伴与渲染分开

人格与用户偏好由共享记忆提供。陪伴策略产出“提醒、回应、待机”等意图，桌宠控制器映射为动作，渲染插件只接收必要状态。切换形象不能丢失记忆和提醒。用户关闭桌宠时，系统按设置降级为通知。

首选对比原生精灵动画与 Canvas。静止时按事件重绘，待机动作尝试 2～6 FPS，移动尝试 12～24 FPS，互动上限初拟 30 FPS。不可见或锁屏时暂停。Live2D、VRM 独立测试 GPU、内存、耗电和输入穿透，暂不承诺同等低占用。
