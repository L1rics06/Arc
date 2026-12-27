[Arc 首页](../README.md) / [文档](README.md) / 程序结构

# Arc 的程序结构

**现在用一个 TypeScript 包，按职责分模块。** 规划器决定该用什么能力，运行时决定这次能不能执行、怎样停止。两者在同一个 Bun 进程内协作。桌面窗口由 Electrobun 托管，命令行演示可以单独运行。

方向已确定的部分包括 TypeScript、Cordis、双核心分工和同一个 Arc 的身份。当前目录对应已经运行的代码。桌面框架、模型、长期存储和常驻进程方案仍可调整，详见[决策记录](decisions.md)。

## 从哪里读代码

```text
src/
├── demo.ts          会议演示入口，连接规划、授权和执行
├── demo-data.ts     从合成草稿确认日程，演示改期和提醒恢复
├── contracts.ts     请求、计划、会议、插件接口等公共类型
├── agent.ts         合成会议演示的结构化能力规划器
├── chat/            问答会话、预览、取消与 Agent 文字回答
├── providers/       模型连接、多模态编码和流式事件解析
├── runtime/         Runtime Core，负责授权核验、任务和资源
├── data/            Data Core，保存日程、历史和待核对的投递
├── plugins/         内置会议插件 v1 和 v2、截图工具
└── desktop/         Windows 托盘、胶囊、快捷框、工具装卸和焦点
```

仓库根目录还有 [tests](../tests/) 用于回归，[scripts](../scripts/) 用于解包。

## 一次提问如何到达模型

1. [桌面宿主](../src/desktop/index.ts)按用户选择展示主面板或快捷框。[沙箱页面](../src/desktop/client.ts)通过[受限消息](../src/desktop/panel.ts)提交文字或请求工具，无法指定模型地址、凭据和历史内容。
2. [工具管理](../src/desktop/tools.ts)按 Cordis 实例挂载截图插件。只有用户点击才调用[本地选区](../src/desktop/capture.ts)。切换入口保留草稿和选区，关闭面板释放未发送图片。
3. [会话](../src/chat/session.ts)核对界面版本并冻结本轮内容。回车后由[问答 Agent](../src/chat/agent.ts)调用[适配器](../src/providers/model.ts)，把文字流传回应用。用户主动查看范围时才创建预览，删减历史会更换预览编号。只有完整问答才进入本次会话历史。
4. 主体收起后，[胶囊](../src/desktop/dock.ts)只接收状态。再次唤起时由会话先交付最新快照。聊天不写入 Data Core，模型输出没有工具执行权。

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

## 确认后怎样保存

[数据演示](../src/demo-data.ts)从运行时取得草稿，模拟用户确认，再通过宿主绑定的 [Data Core](data-core.md) 写入日程。只有演示入口串起两个模块，运行时与数据模块互不导入。插件拿不到数据库连接，普通会话草稿仍留在内存中。

## 改一个功能要动哪里

| 改动 | 从这里开始 | 边界 |
| --- | --- | --- |
| 调整窗口或快捷键 | [desktop](../src/desktop/) | 窗口只收集输入、展示结果。重建窗口不应重建任务 |
| 调整能力选择 | [agent.ts](../src/agent.ts)、[contracts.ts](../src/contracts.ts) | 规划器只读清单，不加载插件，也不能签发凭据 |
| 新增内置能力 | [插件](../src/plugins/)和[受信注册表](../src/runtime/builtins.ts) | 插件依赖公开契约。现有事件仅支持会议，增加其他业务时要先定义输入、输出和权限 |
| 调整取消、恢复或换版 | [任务](../src/runtime/tasks.ts)、[生命周期](../src/runtime/lifecycle.ts)、[版本](../src/runtime/versions.ts) | 任务按实例代次隔离，候选先[预检](../src/runtime/preflight.ts)。用[并发测试](../tests/versions.test.ts)验证迟到回调 |

## 已确认的目标接口

[RFC 003 第二版](rfcs/003-application.md)依据[首轮场景评议](cases/interface-analysis.md)展示目标调用路径。界面通过 `AppSession` 连接应用，受信宿主通过 [`onTrigger`](rfcs/003-application.md#trigger) 提交事件，应用通过 Runtime 的 [`availability`](rfcs/003-application.md#availability) 查询可用时段。只有受信服务可以按范围访问 Data Core。

Phase 2 首轮实现会话提交、预览、确认、取消和订阅。会议演示仍由运行时调用规划器。`onTrigger`、`availability` 与聊天工具执行尚未接入。
