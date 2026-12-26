[Arc 首页](../README.md) / [路线](roadmap.md) / Phase 1

# Phase 1 · Agent Core 与 Runtime Core

**2026-12-26，进行中。** 首条功能路径使用本地合成会议。Agent Core 从结构化任务中选择受信能力，Runtime Core 按任务授权和清理。关联 D02、D03、D06、D07、D11 和 [RFC 002](rfcs/002-scopes.md)。Phase 0 的实验代码单独保留，双核心不依赖桌面窗口或模型 SDK。

## 可以试什么

在仓库根目录执行 `bun run demo`。Windows 发布包也提供托盘菜单“演示会议草稿（合成）”。每次演示创建独立会话，执行以下流程。

1. 为合成项目请求监听会议消息。Agent Core 在清单中选中 `meeting.draft`，没有执行权限的启动被拒绝。
2. 演示宿主只为这项任务授予读取会议和提出草稿的权限。运行时按需加载插件，用合成事件生成 15:30 的草稿。
3. 取消任务并卸载。此时收到的改期不覆盖原草稿。尝试恢复时必须重新授权。
4. 新实例重放同一会议的第 2 版，时间更新到 16:00。重复消息不产生第二份草稿。结束后回收任务并关闭运行时。

不读取真实聊天，不创建日历事件。演示中的授权由固定合成夹具提供。草稿只在当前宿主会话存在，插件卸载不删除宿主持有的结果。跨进程恢复仅在 [Phase 0 合成偏好](phase0.md)中验证过。

## 代码边界

| 入口 | 责任与限制 |
| --- | --- |
| [领域契约](../src/core/contracts.ts)、[清单解析](../src/core/manifest.ts) | 只解析数据。拒绝未知字段、非法权限和重复 ID。版本化入口由[受信注册表](../src/core/builtins.ts)绑定，清单不能指定源文件 |
| [Agent Core](../src/core/agent.ts) | 处理结构化意图，匹配唯一能力，遇到未知或歧义时停止。计划不携带权限 |
| [授权入口](../src/core/authority.ts) | 一次性凭据绑定任务、项目、意图、能力、版本、权限、期限与撤销信号。只将核验接口交给运行时 |
| [Runtime Core](../src/core/runtime.ts) | 校验计划和授权后才加载模块。Cordis 提供服务注入、事件、任务跟踪与释放。实例按代次隔离，保留最近 512 条不含会议正文的生命周期事件 |
| [会议插件](../src/plugins/meeting.ts)、[草稿服务](../src/core/drafts.ts) | 只向插件暴露任务信号、订阅和清理登记。宿主筛选项目，在异步结果返回后复查授权、代次、来源版本，拒绝旧值和冲突重放 |

取消、撤权、到期和关闭先停止接单并中止信号，再等待清理。默认 2 秒为本轮实验的清理超时参数。清理失败或超时记录 `quarantined`，拒绝在当前宿主再次挂载同版本。这不能强制停止任意进程内代码。首版仅运行内置受信插件，不能据此允许第三方或模型生成代码直接执行。

## 验证与交接

```powershell
bun install --frozen-lockfile
bun run check
bun run test
bun run demo
bun run build
./scripts/unpack.ps1
./.lab/release/ArcLab/bin/bun.exe .lab/release/ArcLab/Resources/app/probe/phase1.js
./.lab/release/ArcLab/bin/bun.exe test ./tests
cargo build --locked --release --manifest-path native/Cargo.toml
./scripts/measure.ps1 -Modes panel,cold -Rounds 1 -HoldMs 1000 -IntervalMs 250
bun scripts/report.ts .lab/run-20261226-155439-804 --verify
```

报告路径替换为测量脚本打印的本轮目录。Rust 仅用于独立冷唤起对照。开发 Bun 1.3.14 与发布包 Bun 1.3.13 各通过 18 个测试，类型检查与稳定包构建通过，源码和发布包内的演示均运行成功。[11 个双核心测试](../tests/core.test.ts)覆盖装卸、撤权、过期、并行任务、重放、迟到结果、初始化失败和回收异常。接入后追加的 4 次快捷键回归全部通过。未人工点击托盘菜单，未测试真实输入法、跨进程草稿或真实用户授权交互。

下一步在同一运行时验证版本切换时旧任务的处置与新任务路由，提供可检查的运行状态和取消原因。模型、聊天与实际工具执行按路线进入 Phase 2。性能预算不作为本阶段退出门槛。
