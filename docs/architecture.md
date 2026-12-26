[Arc 首页](../README.md) / [文档](README.md) / 程序结构

# Arc 的程序结构

**现在用一个 TypeScript 包，按职责分模块。** 规划器决定该用什么能力，运行时决定这次能不能执行、怎样停止。两者在同一个 Bun 进程内协作。桌面窗口由 Electrobun 托管，命令行演示可以单独运行。

方向已确定的部分包括 TypeScript、Cordis、双核心分工和同一个 Arc 的身份。当前目录对应已经运行的代码。桌面框架、模型、长期存储和常驻进程方案仍可调整，详见[决策记录](decisions.md)。

## 从哪里读代码

```text
src/
├── demo.ts          会议演示入口，连接规划、授权和执行
├── contracts.ts     请求、计划、会议、插件接口等公共类型
├── agent.ts         Agent Core，当前按结构化意图匹配能力
├── runtime/         Runtime Core，负责授权核验、任务和资源
├── plugins/         内置会议插件 v1 和 v2
├── desktop/         Windows 托盘、快捷键、窗口和焦点
└── experiments/     Phase 0 对照实验，含合成偏好存储
```

仓库根目录还有 [tests](../tests/) 用于回归，[scripts](../scripts/) 用于打包和验证，[native](../native/) 用于 Rust 待机实验。正常运行会议演示不需要编译 Rust。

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

1. **选能力**　[演示入口](../src/demo.ts)调用 `runtime.plan()`。运行时把当前生效的清单交给[规划器](../src/agent.ts)。只有唯一匹配才能生成计划，计划本身没有权限。
2. **给这次任务授权**　演示用固定合成数据代替用户确认。[授权模块](../src/runtime/authority.ts)签发一次性凭据。[运行时](../src/runtime/index.ts)在 `start()` 时重新检查计划、凭据和有效期，再由 Cordis 挂载插件。
3. **处理事件**　`publish()` 将会议交给指定任务。[插件](../src/plugins/meeting.ts)只提出标题和时间建议。运行时检查任务仍在运行、授权仍有效、来源没有更新，才写入[会话草稿](../src/runtime/drafts.ts)。
4. **停止或换版**　取消任务会撤销写入资格并回收监听。切换版本只影响新任务。草稿由宿主持有，卸载插件不会删除它，退出会话后也不会自动保存。

**目前快捷面板与这条路径分开。** [桌面入口](../src/desktop/index.ts)用快捷键打开[输入框](../src/desktop/panel.ts)，用托盘菜单运行演示。面板里的文字还没有发送给规划器。

## 改一个功能要动哪里

| 改动 | 从这里开始 | 边界 |
| --- | --- | --- |
| 调整窗口或快捷键 | [desktop](../src/desktop/) | 窗口只收集输入、展示结果。重建窗口不应重建任务 |
| 调整能力选择 | [agent.ts](../src/agent.ts)、[contracts.ts](../src/contracts.ts) | 规划器只读清单，不加载插件，也不能签发凭据 |
| 新增内置能力 | [插件](../src/plugins/)和[受信注册表](../src/runtime/builtins.ts) | 插件依赖公开契约。现有事件仅支持会议，增加其他业务时要先定义输入、输出和权限 |
| 调整取消、恢复或换版 | [任务](../src/runtime/tasks.ts)、[生命周期](../src/runtime/lifecycle.ts)、[版本](../src/runtime/versions.ts) | 任务按实例代次隔离，候选先[预检](../src/runtime/preflight.ts)。用[并发测试](../tests/versions.test.ts)验证迟到回调 |
| 复测早期技术选型 | [experiments](../src/experiments/) | 实验用的 SQLite 和 Cordis 示例独立于正式任务，不能当作长期记忆实现 |

## 接下来怎样接入聊天

**Phase 2 建议先做一条从面板到工具的完整路径。** 在桌面与双核心之间加入应用层，负责一次对话的输入、待确认计划、取消信号和结果。用户关闭面板后重新打开，应用层按任务标识恢复展示。模型适配器负责把文本转换成回答或结构化工具请求。涉及执行时，仍走现有的授权和运行时接口。

之后需要跨会话保留的偏好与承诺，交给独立的[记忆服务](memory.md)或日程服务。插件只获得当次任务所需的片段。反思沿用同一个 Arc 的身份，按[提案 P11](evolution.md#review)读取获准证据，候选改动经过[独立验收](rfcs/001-evolution.md)后才能采用。

这些是后续设计，当前没有创建空模块。出现独立发布、平台依赖或进程隔离需求时，再评估拆包或拆进程。进程内插件接口只适用于受信代码，详情见[权限边界](trust.md)。
