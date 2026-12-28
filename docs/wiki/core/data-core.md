# 日程改期后，Arc 怎样找回正确的提醒？

**首版范围**　[D12](../project/decisions.md) 将需要跨会话保留的数据交给独立的 Data Core。首版采用 Bun 自带的 SQLite，验证单机上的合成日程。用户确认和提醒投递由演示程序模拟。桌面面板、真实日历、操作系统唤醒、跨设备同步和长期记忆尚未接入。

## 先看一场会议

在仓库根目录运行 `bun run demo:data`。[演示程序](https://github.com/L1rics06/Arc/blob/main/src/demo-data.ts)从现有插件取得会议草稿，卸载插件后，单独模拟用户确认。日程从 15:00 改到 16:00，始终提前半小时提醒。演示用新进程重新打开数据库，结束后删除临时文件。

| 要回答的问题 | 本例的结果 | 对应调用 |
| --- | --- | --- |
| 发生过什么？ | 创建、改期，随后领取提醒、确认送达。按写入顺序保留四条记录 | `events.query(id)` |
| 现在以哪版为准？ | 同一场会议已是第 2 版，16:00 开始 | `schedules.get(id)` |
| 接下来要做什么？ | 14:30 没有到期项，旧回调被拒绝。15:30 可领取一次 | `schedules.list()`、`schedules.due()`、`delivery.claim(...)` |

## 一次改期怎样写入

[宿主](https://github.com/L1rics06/Arc/blob/main/src/demo-data.ts)打开数据库，通过 `bind` 固定用户、项目、有效期、撤销信号和权限。读日程、写日程、读历史、处理投递分别授权。宿主用 `authorize` 核对具体写入内容，用 `isCurrent` 判断调用实例是否仍然有效。草稿授权不会自动获得写入权限。插件没有数据库连接。

| 字段 | 怎样使用 |
| --- | --- |
| `id` | 标识用户和项目范围内的一场日程。改期时保持不变 |
| `expectedRevision` | 调用方看过的日程版本。其他连接已修改时会拒绝本次操作，有读取权限时可重新查询 |
| `operationId` | 标识一次操作。重试沿用原值，返回原回执。相同标识搭配不同内容会被拒绝 |
| `startsAt`、`remindBeforeMinutes` | 开始时间使用 Unix 毫秒。提前量以分钟计，0 表示准点，`null` 表示无需提醒 |
| `claimId` | 指向原领取操作的 `operationId`，防止迟到的投递结果覆盖新安排 |

`schedules.create` 创建第 1 版。`schedules.update` 提交完整新安排，修订号递增。改动开始时间或提醒时间会替换原安排，只改标题会保留原投递状态。`schedules.cancel` 让日程退出有效列表，保留取消状态和历史。

日程、提醒状态和历史在同一事务里提交。写入期间授权失效或实例已被替换，整笔回滚。当前记录包含标题，历史保留操作标识、时间、修订号、结果及用于识别重试的内容摘要，不另存标题、原始对话或凭据。

## 提醒已发出，进程却没拿到回执怎么办？

1. 宿主重新获得权限后查询有效日程，只为等待中的提醒安排唤醒。休眠错过的提醒也会出现在到期列表，是否补发留给宿主决定。
2. 到点后按修订号领取。只有首次领取返回 `acquired: true`，才可尝试投递。领取后进入待核对状态。
3. 进程中断后，通过 `delivery.unconfirmed()` 找回待核对项。结果未知时不会自动重发。宿主核实结果后调用 `delivery.resolve`，仅在确认未送达且计划仍有效时才允许重新领取。

本地事务只能约束本地领取和回执。外部服务是否送达，还需要独立核对。已发出的通知也无法通过取消日程收回。

## 验证范围

[数据测试](https://github.com/L1rics06/Arc/blob/main/tests/data.test.ts)覆盖改期、取消、冲突、未知投递、撤权与存储版本。

[数据类型](https://github.com/L1rics06/Arc/blob/main/src/data/contracts.ts) · [读写实现](https://github.com/L1rics06/Arc/blob/main/src/data/index.ts) · [本地表结构](https://github.com/L1rics06/Arc/blob/main/src/data/schema.ts) · [12 个待评价场景](../cases/interface-review.md)
