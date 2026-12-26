[Arc 首页](../README.md) / [路线](roadmap.md) / Phase 1

# Phase 1 · Agent Core 与 Runtime Core

**2026-12-26，合成路径验收通过。** Agent Core 从结构化任务中选择受信能力，Runtime Core 按任务授权和回收资源。关联 D02、D03、D06、D07、D11 和 [RFC 002](rfcs/002-scopes.md)。双核心不依赖桌面窗口或模型 SDK。

## 运行合成演示

在仓库根目录执行 `bun run demo`。Windows 发布包也提供托盘菜单“演示会议草稿（合成）”。每次演示创建独立会话。

1. Agent Core 为监听会议任务选中 `meeting.draft`。无授权启动被拒绝。演示宿主以固定合成夹具授予本次任务读取会议与提出草稿的权限。
2. v1 开始监听。v2 在独立作用域预检并释放测试资源，随后接管新任务。已接单的 v1 继续生成 15:30 的草稿，保留标题内部的连续空格。
3. 取消任务并卸载。此时收到的改期不会覆盖原草稿。检查停止原因，按当前版本重新规划并授权。
4. 新任务用 v2 重放同一会议的第 2 次修订，时间更新到 16:00，标题内部的连续空格合并。重复消息不产生第二份草稿。停止后切回 v1，已有成果保持不变。

## 宿主接口

| 调用 | 用途与边界 |
| --- | --- |
| `plan(request)`、`start(plan, ticket)` | [Agent Core](../src/agent.ts)按当前清单匹配唯一意图。[授权入口](../src/runtime/authority.ts)签发一次性凭据，绑定任务、项目、意图、能力版本及路由代次，受权限、有效期和撤销信号限制。启动时再次核对 |
| `versions()`、`switchVersion(id, version)`、`changes()` | [版本管理](../src/runtime/versions.ts)检查生效版本、可用性和隔离情况。切换与回切走相同预检，保存最近 128 次进入预检流程的结果 |
| `list(project?)`、`inspect(generation)`、`history()` | [任务状态](../src/runtime/tasks.ts)返回不可变快照，包含计划、实际所需权限、期限、在途数量、最近处理结果、停止原因和清理结果。保留全部活动任务、最近 128 个终态和 512 条事件，不记录凭据或会议正文 |
| `publish(project, meeting, generation?)` | 同项目有多个可接单实例时必须指定代次。明确指定的代次不可用时拒绝分派。无目标且未指定代次时忽略消息 |
| `cancel(generation)`、`replan(generation)` | 加载中也可取消。旧代次不能取消同名新任务。只从已释放的实例提取请求，重新选择版本，不继承授权。补发消息由宿主负责 |
| `drafts(project)`、`close()` | [草稿服务](../src/runtime/drafts.ts)按项目和来源保留当前会话内的最新成果。关闭会中止预检与任务，可重复调用。返回 `released` 或 `quarantined`，后者表示存在隔离记录或无法确认完整回收 |

## 切换、停止与故障处置

[清单解析](../src/runtime/manifest.ts)只接受数据，拒绝未知字段、非法权限和重复 ID。仅支持[静态注册](../src/runtime/builtins.ts)的[会议 v1](../src/plugins/meeting.ts) 和 [v2](../src/plugins/meeting-v2.ts)。二者意图、权限和数据格式相同。[预检](../src/runtime/preflight.ts)只给候选合成事件，没有正式凭据、存储或事件源。通过后同步替换新任务入口，路由代次递增，切回相同版本也不能复用旧凭据。预检期间旧路由正常接单，竞争切换被拒绝。预检失败保留原路由。

[运行时](../src/runtime/index.ts)由 Cordis 管理服务、监听、在途任务和回收。[插件作用域](../src/runtime/lifecycle.ts)只在初始化期间允许登记清理动作和一个会议处理器。实例从 `loading` 进入 `running`，停止时进入 `stopping`，回收后进入 `finished`。拒绝启动单独记录为 `denied`。单次处理失败不结束订阅。提交前复查授权、实例代次和来源修订号，旧回调不得覆盖新修订，插件不能自行改期。

取消、撤权、到期和关闭先停止接单，通知插件中止，再等待在途任务和逆序清理。初始化、预检和回收各阶段的默认等待参数为 2 秒。清理抛错仍尝试其他释放动作。预检超时、清理失败或无法确认释放时，隔离该版本并停止同版实例，其他版本可继续服务。进程内无法强制终止不合作的代码。隔离仅在当前宿主生效，不能据此开放第三方或模型生成代码。

## 验证与交接

```powershell
bun install --frozen-lockfile
bun run check
bun run test --dots
bun run demo
bun run build
./scripts/unpack.ps1
./.lab/release/ArcLab/bin/bun.exe .lab/release/ArcLab/Resources/app/probe/demo.js
./.lab/release/ArcLab/bin/bun.exe test ./tests --dots
```

开发 Bun 1.3.14 与发布包 Bun 1.3.13 分别通过 32 个测试。类型检查、Windows 稳定构建、源码和包内演示均通过。[基础测试](../tests/core.test.ts)和[切换与生命周期测试](../tests/versions.test.ts)各 11 个，覆盖切换竞争、回切授权、迟到结果、半初始化、异常回收和关闭。另有 3 个[提案 P11 的合成走查](../tests/reflection.test.ts)，没有接入产品，其他 7 个为原有回归。

目录调整后复测了空进程、保存与恢复、面板和冷启动。首次唤起、隐藏后重开、销毁后重建和冷启动均收到真实按键回执。以下为当次命令，复跑时将报告目录替换为脚本输出的新目录。

```powershell
./scripts/measure.ps1 -Modes empty,save,restore,panel,cold -Rounds 1 -Seconds 2 -Warmup 1 -HoldMs 1100 -IntervalMs 250
bun scripts/report.ts .lab/run-20261226-164010-083 --verify
```

冷启动对照需要先按 [Phase 0 记录](phase0.md)编译 Rust 实验。未人工点击托盘菜单，未接入真实聊天、日历或用户授权交互。任务恢复仅限本次会话重新规划。

Phase 2 优先从快捷面板复用这条路径，展示授权范围、执行结果和停止原因，再接入模型与工具。性能预算按 D11 留到 Phase 5。
