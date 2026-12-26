# Arc

Arc 是一个开发中的个人桌面智能体。它的目标是让你从任意应用唤起助手，交代一件事，过几天再回来时，它仍记得你确认过的决定。

**当前可体验的是 Windows 快捷面板和两段离线演示。** 面板可以唤起和输入。演示用合成会议验证任务执行和提醒恢复，尚未接入聊天模型、真实日历或长期记忆。

**参与讨论**　从 [12 个使用场景](docs/cases/interface-review.md)里挑几条，说说你希望 Arc 怎样处理。

## 跑一次会议演示

在仓库根目录使用 Bun 1.3.14，无需模型密钥。

```powershell
bun install --frozen-lockfile
bun run demo
```

例会从 15:30 改到 16:00。你会看到 Arc 拒绝未授权的请求、生成草稿、停止监听，再在重新授权后更新原草稿。中途插件从 v1 切到 v2，旧任务可以继续运行。

再运行 `bun run demo:data`，可以看另一场会议从 15:00 改到 16:00 后，[Data Core](docs/data-core.md) 如何在重新打开数据库后找回正确的提醒。演示结束会清理临时数据。

## 程序怎么工作

[规划器](src/agent.ts)根据请求选择能力。[运行时](src/runtime/index.ts)检查授权，按需加载[插件](src/plugins/)，并在结果写入前复查任务是否仍有效。插件停止后，草稿留在当前会话。

- **想看代码**　从[程序结构与调用路径](docs/architecture.md)开始。
- **想评审设计**　查看[应用层与双核心接口提案](docs/rfcs/003-application.md)。
- **想试桌面版**　查看 [Windows 启动步骤](docs/desktop.md#run)。
- **想了解接下来做什么**　查看[开发路线](docs/roadmap.md)或[文档目录](docs/README.md)。
