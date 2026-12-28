# Arc Wiki

Arc 是一个 Windows 桌面陪伴助手。按 **Ctrl + Alt + F9** 在鼠标旁提问，稍后点开桌面胶囊，接着刚才的话题聊。

<div class="grid cards" markdown>

-   :material-monitor: **试用 Arc**

    从 [Windows 安装与启动](desktop/windows.md#run) 开始，试试[框选一张图提问](phases/phase2.md)。

-   :material-code-tags: **参与开发**

    [跑通离线演示](project/contributing.md)，按功能找到[源码与测试](project/contributing.md#modules)。

-   :material-vector-polyline: **理解设计**

    读[产品场景](project/product.md)，再跟着[一次截图提问](rfcs/003-application.md#ask)看各模块如何配合。

-   :material-map-outline: **查看路线**

    对照[开发路线](project/roadmap.md)和[决策记录](project/decisions.md)，区分已实现功能与设计目标。

</div>

> **版本说明**　公开主分支支持文字对话、手动选区和连续追问。单次看屏、后台观察的文档来自开发版。桌宠和长期记忆属于产品目标。

## 按问题找设计

| 想弄清什么 | 从这里读 | 深入一层 |
| --- | --- | --- |
| 换个窗口，怎样接着聊？ | [桌面交互](desktop/windows.md) | [应用层调用图](rfcs/003-application.md#modules) |
| Arc 怎样决定下一步？ | [Agent Core](rfcs/005-agent-core.md#framework) | [单步决策循环](rfcs/006-agent-loop.md#loop) |
| 新工具怎样接入和组合？ | [能力选择](core/capabilities.md) | [插件设计检查](rfcs/004-capabilities.md#review) |
| 谁能执行，取消后谁来清理？ | [权限边界](core/trust.md) | [运行时](core/runtime.md) · [任务回收与恢复](rfcs/002-scopes.md) |
| 日程改期后，怎样避免旧提醒响起？ | [Data Core](core/data-core.md) | [提醒时段与冲突](rfcs/003-application.md#availability) |
| 纠正一次，怎样影响下一次？ | [共享记忆](learning/memory.md) | [自进化](learning/evolution.md) · [改进评估](learning/evaluation.md) |


## 设计规范与提案

设计状态以[决策记录](project/decisions.md)为准。D 表示已确认，P 是提案，V 是待验证问题。已采纳的设计可能只实现了一部分。

| 文档 | 解决的问题 | 常用章节 |
| --- | --- | --- |
| [001 · 澄清与纠错](rfcs/001-evolution.md) | 什么时候追问，怎样接受纠正 | [补充信息](rfcs/001-evolution.md#clarify) · [用户反馈](rfcs/001-evolution.md#feedback) |
| [002 · 任务作用域](rfcs/002-scopes.md) | 插件停止后，哪些资源收回、哪些成果保留 | [记忆访问](rfcs/002-scopes.md#memory) |
| [003 · 应用层](rfcs/003-application.md) | 一次请求怎样跨模块流转 | [主动搭话](rfcs/003-application.md#trigger) · [确认提醒](rfcs/003-application.md#confirm) · [接口](rfcs/003-application.md#contracts) |
| [004 · 插件与能力](rfcs/004-capabilities.md) | 能力怎样组合，资源冲突怎么判断 | [组合原语](rfcs/004-capabilities.md#primitives) · [槽位与借用](rfcs/004-capabilities.md#binding) |
| [005 · Agent Core](rfcs/005-agent-core.md) | Arc 长期怎样了解用户、调整行为 | [活动](rfcs/005-agent-core.md#activity) · [画像](rfcs/005-agent-core.md#profile) · [主动学习](rfcs/005-agent-core.md#learning) |
| [006 · 决策循环](rfcs/006-agent-loop.md) | 一次决定分几步，每步给模型看什么 | [可见范围](rfcs/006-agent-loop.md#visibility) · [接口](rfcs/006-agent-loop.md#contracts) · [策略改进](rfcs/006-agent-loop.md#evolution) |


## 交互案例

从 [12 道场景题](cases/interface-review.md)选一个熟悉的情境，再对照[首轮分析](cases/interface-analysis.md)。也可以看[用户怎样纠正 Arc](cases/clarification.md)或[改期后如何恢复提醒](core/data-core.md)。
