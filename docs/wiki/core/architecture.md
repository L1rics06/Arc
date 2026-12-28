# Arc 的程序结构

> **版本说明**　单次看屏与后台观察属于开发版，尚未包含在公开主分支。本文也介绍了这些功能的设计与限制。

**现在用一个 TypeScript 包，按职责分模块。** 规划器决定该用什么能力，运行时决定这次能不能执行、怎样停止。两者在同一个 Bun 进程内协作。桌面窗口由 Electrobun 托管，命令行演示可以单独运行。

**设计基线**　Agent Core 理解与规划，Runtime Core 核验与执行，Data Core 管理历史、状态和安排。三者服务于同一个 Arc。应用协调与宿主入口沿用 [RFC 003](../rfcs/003-application.md#modules)。三个 Core 和必要基础设施之外的功能均可插件化，按 [RFC 004](../rfcs/004-capabilities.md) 设计能力组合、提供者槽位与资源借用。

[RFC 005 · D20～D22](../rfcs/005-agent-core.md) 确定 Agent Core 的决策循环、用户画像词条树和主动学习方向。Agent 根据情境决定是否提问，应用协调交互，受信记忆服务负责获准的保留。模型提出的策略改进须独立验收。

内部模块接口仍在评审。[RFC 006](../rfcs/006-agent-loop.md#contracts) 说明如何把一次决定拆成可独立检查的阶段，并保留 RFC 003 的公开调用方式。

下方目录描述现有实现。TypeScript 和 Cordis 已确定，通用原语的实现形式、桌面框架、模型、长期存储和常驻进程方案仍可调整，详见[决策记录](../project/decisions.md)。

## 从哪里读代码

```text
src/
├── demo.ts          会议演示入口，连接规划、授权和执行
├── demo-data.ts     从合成草稿确认日程，演示改期和提醒恢复
├── contracts.ts     请求、计划、会议、插件接口等公共类型
├── agent.ts         合成会议演示的结构化能力规划器
├── chat/            问答会话、预览、取消、看屏提议与 Agent 文字回答
├── providers/       模型连接、多模态编码、流式事件解析和看屏提议校验
├── runtime/         Runtime Core，负责授权核验、任务和资源
├── data/            Data Core，保存日程、历史、观察记录和待核对的投递
├── plugins/         内置会议插件 v1 和 v2、截图、单次看屏与观察分析
└── desktop/         Windows 托盘、胶囊、快捷框、工具装卸、观察页面和焦点
```

仓库根目录还有 [tests](https://github.com/L1rics06/Arc/tree/main/tests/) 用于回归，[scripts](https://github.com/L1rics06/Arc/tree/main/scripts/) 用于解包。

**看屏与观察的模块**　单次看屏和后台静默观察（见 [Phase 2](../phases/phase2.md#screen-observe)）分散在四层：

- [chat/agent.ts](https://github.com/L1rics06/Arc/blob/main/src/chat/agent.ts)　`decide` 按事件推进单步决策，接收模型的原生看屏提议
- `chat/policies.ts`　本地规则判断明确的看屏请求，不调用模型
- `providers/screen-tool.ts`　严格校验两种协议流里的看屏提议
- `runtime/screen.ts`　单次看屏的 Cordis 运行时，每次挂载一代，丢弃迟到结果
- `runtime/observer.ts`　后台观察调度，逐轮采样并两次核验前台来源
- `runtime/png.ts`　统一校验手动、单次和观察截图，拒收无效或超限 PNG
- `plugins/screen-once.ts`　`screen.once` 单次主屏工具定义
- `plugins/observe.ts`　观察分析插件，单图输出受限 JSON 摘要
- `data/observations.ts`　观察记录的本地 SQLite 存储，保留最近 100 条和 30 天
- `desktop/observation-controller.ts`　观察状态与记录的宿主控制器，按修订丢弃过期命令
- `desktop/observation-view.ts`　记忆页的观察状态与记录展示
- `desktop/observe-source.ts`　经 PowerShell 采集目标窗口画面并校验前台来源

## 一次提问如何到达模型

1. [桌面宿主](https://github.com/L1rics06/Arc/blob/main/src/desktop/index.ts)按用户选择展示主面板或快捷框。[沙箱页面](https://github.com/L1rics06/Arc/blob/main/src/desktop/client.ts)通过[受限消息](https://github.com/L1rics06/Arc/blob/main/src/desktop/panel.ts)提交文字或请求工具，无法指定模型地址、凭据和历史内容。
2. [工具管理](https://github.com/L1rics06/Arc/blob/main/src/desktop/tools.ts)按 Cordis 实例挂载截图插件。只有用户点击才调用[本地选区](https://github.com/L1rics06/Arc/blob/main/src/desktop/capture.ts)。切换入口保留草稿和选区，关闭面板释放未发送图片。
3. [会话](https://github.com/L1rics06/Arc/blob/main/src/chat/session.ts)核对界面版本并冻结本轮内容。回车后由[问答 Agent](https://github.com/L1rics06/Arc/blob/main/src/chat/agent.ts)调用[适配器](https://github.com/L1rics06/Arc/blob/main/src/providers/model.ts)，把文字流传回应用。用户主动查看范围时才创建预览，删减历史会更换预览编号。只有完整问答才进入本次会话历史。
4. 主体收起后，[胶囊](https://github.com/L1rics06/Arc/blob/main/src/desktop/dock.ts)只接收状态。再次唤起时由会话先交付最新快照。聊天不写入 Data Core，模型输出没有工具执行权。

## 一条会议请求怎样变成草稿

```mermaid
sequenceDiagram
  participant D as 演示入口
  participant R as 运行时
  participant A as 规划器
  participant P as 会议插件
  D->>R: plan 请求监听会议
  R->>A: 请求和当前可用的能力清单
  A-->>R: 选中会议草稿能力及版本
  R-->>D: 返回计划
  D->>R: start 提交计划和一次性凭据
  R->>P: 校验通过，挂载指定版本
  D->>R: publish 提交会议消息
  R->>P: 分派给对应任务
  P-->>R: 建议标题和时间
  R->>R: 复查授权和修订号，保存草稿
  D->>R: drafts 查询结果
  R-->>D: 返回当前草稿
```

1. **选能力**　[演示入口](https://github.com/L1rics06/Arc/blob/main/src/demo.ts)调用 `runtime.plan()`。运行时把当前生效的清单交给[规划器](https://github.com/L1rics06/Arc/blob/main/src/agent.ts)。只有唯一匹配才能生成计划，计划本身没有权限。
2. **给这次任务授权**　演示用固定合成数据代替用户确认。[授权模块](https://github.com/L1rics06/Arc/blob/main/src/runtime/authority.ts)签发一次性凭据。[运行时](https://github.com/L1rics06/Arc/blob/main/src/runtime/index.ts)在 `start()` 时重新检查计划、凭据和有效期，再由 Cordis 挂载插件。
3. **处理事件**　`publish()` 将会议交给指定任务。[插件](https://github.com/L1rics06/Arc/blob/main/src/plugins/meeting.ts)只提出标题和时间建议。运行时检查任务仍在运行、授权仍有效、来源没有更新，才写入[会话草稿](https://github.com/L1rics06/Arc/blob/main/src/runtime/drafts.ts)。
4. **停止或换版**　取消任务会撤销写入资格并回收监听。切换版本只影响新任务。草稿由宿主持有，卸载插件不会删除它，退出会话后也不会自动保存。

**目前快捷面板与这条路径分开。** [桌面入口](https://github.com/L1rics06/Arc/blob/main/src/desktop/index.ts)用快捷键打开[输入框](https://github.com/L1rics06/Arc/blob/main/src/desktop/panel.ts)，用托盘菜单运行演示。面板里的文字还没有发送给规划器。

## 确认后怎样保存

[数据演示](https://github.com/L1rics06/Arc/blob/main/src/demo-data.ts)从运行时取得草稿，模拟用户确认，再通过宿主绑定的 [Data Core](data-core.md) 写入日程。只有演示入口串起两个模块，运行时与数据模块互不导入。插件拿不到数据库连接，普通会话草稿仍留在内存中。

## 改一个功能要动哪里

| 改动 | 从这里开始 | 边界 |
| --- | --- | --- |
| 调整窗口或快捷键 | [desktop](https://github.com/L1rics06/Arc/tree/main/src/desktop/) | 窗口只收集输入、展示结果。重建窗口不应重建任务 |
| 调整能力选择 | [agent.ts](https://github.com/L1rics06/Arc/blob/main/src/agent.ts)、[contracts.ts](https://github.com/L1rics06/Arc/blob/main/src/contracts.ts) | 规划器只读清单，不加载插件，也不能签发凭据 |
| 新增内置能力 | [插件](https://github.com/L1rics06/Arc/tree/main/src/plugins/)和[受信注册表](https://github.com/L1rics06/Arc/blob/main/src/runtime/builtins.ts) | 插件依赖公开契约。现有事件仅支持会议，增加其他业务时要先定义输入、输出和权限 |
| 调整取消、恢复或换版 | [任务](https://github.com/L1rics06/Arc/blob/main/src/runtime/tasks.ts)、[生命周期](https://github.com/L1rics06/Arc/blob/main/src/runtime/lifecycle.ts)、[版本](https://github.com/L1rics06/Arc/blob/main/src/runtime/versions.ts) | 任务按实例代次隔离，候选先[预检](https://github.com/L1rics06/Arc/blob/main/src/runtime/preflight.ts)。用[并发测试](https://github.com/L1rics06/Arc/blob/main/tests/versions.test.ts)验证迟到回调 |

## 已确认的目标接口

[RFC 003 第二版](../rfcs/003-application.md)依据[首轮场景评议](../cases/interface-analysis.md)展示目标调用路径。界面通过 `AppSession` 连接应用，受信宿主通过 [`onTrigger`](../rfcs/003-application.md#trigger) 提交事件，应用通过 Runtime 的 [`availability`](../rfcs/003-application.md#availability) 查询可用时段。只有受信服务可以按范围访问 Data Core。

Phase 2 首轮实现会话提交、预览、确认、取消和订阅。会议演示仍由运行时调用规划器。`onTrigger`、`availability` 与聊天工具执行尚未接入。
