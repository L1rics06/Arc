# Arc

Arc 是一个开发中的桌面陪伴助手。设想你上网时遇到一张看不懂的图，按快捷键截一小块问它，过一会儿点开桌宠还能接着聊。你可以让它帮忙记事、在获准时主动搭话，也可以让它安静一阵。

**Phase 2 进行中。** 点击胶囊展开 Arc，或按 **Ctrl + Alt + F9** 在鼠标旁提问。输入文字后按 Enter 直接发送，Shift + Enter 换行。点「截图」框选、标注，点「完成」放回输入框，再按 Enter 提问。两个入口共用同一段对话。详见 [Windows 启动步骤](docs/desktop.md#run)和[模型配置与验收](docs/phase2.md)。

点标题栏齿轮或托盘「设置」打开[设置页](docs/desktop.md#settings)，可以切换模型、控制关窗后是否继续回答、显示胶囊或启停截图工具。拖动胶囊或主面板标题栏就能换位置，托盘里可选「移回右下角」。右键点击胶囊，可以预览 Arc 主动搭话的样子。示例只在本机显示，不启动观察或自动搭话。

当前会话只保留在进程内，最多带入最近八轮文字，截图只用于本轮。桌宠、主动观察、长期记忆和实际工具执行还没有接入面板。

![Arc 胶囊、快捷框、主动搭话气泡和主面板的合成示例](output/Arc-phase2.png)

**参与讨论**　阅读[陪伴场景与首轮接口评议](docs/cases/interface-analysis.md)，或从 [12 个使用场景](docs/cases/interface-review.md)里挑几条独立评价。

## 跑一次离线会议演示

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
- **想看调用过程**　查看 [RFC 003 的模块关系和场景时序图](docs/rfcs/003-application.md)。
- **想试桌面版**　查看 [Windows 启动步骤](docs/desktop.md#run)。
- **想了解接下来做什么**　查看[开发路线](docs/roadmap.md)或[文档目录](docs/README.md)。
