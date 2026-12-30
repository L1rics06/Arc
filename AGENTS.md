# Arc 项目协作指南

默认用中文沟通和写文档。先看 [README](README.md)、[更新记录](CHANGELOG.md) 和 [贡献指南](docs/wiki/project/contributing.md)，核对工作区已有改动。若根目录存在 `AGENTS.local.md`，接手时一并阅读，按其中的架构、设计决策和本地维护约定工作。保护用户尚未提交的修改。

## 版本管理

- `package.json` 的 `version` 是唯一版本来源。Electrobun 打包、设置 → 关于、启动脚本和 Git 标签共用该版本。发布历史维护在 `CHANGELOG.md`，新版本排在最上面。
- 每完成一个可独立使用的新功能，执行一次 `bun run bump minor "功能说明"`。每个独立发布的修复用 `bun run bump patch "修复说明"`。只有用户确认不兼容变更后才用 `major`。同一功能的调试、重复构建和纯文档整理不重复升号。
- 各功能分别交付，每个版本有独立的发布提交、对应的更新记录和同名带注释标签 `vX.Y.Z`。同一轮有多个独立功能时逐个完成、验证、提交和标记。不得伪造历史版本、重打已有标签或强推。
- 发布前先执行 `bun run version:check`，按下方流程完成验证。检查 `git diff --cached --name-status` 和暂存差异，明确选取相关路径。提交后在干净的工作区执行 `bun run version:tag`。获得推送授权后，将当前分支和本次的标签一起推送并核对远端提交。不得顺带发布其他本地分支或标签。

## Windows 构建和启动

- 使用 Windows x64、PowerShell 7 和 Bun 1.3.14。依赖使用 `bun install --frozen-lockfile`。统一开发命令是 `bun run dev`，负责构建、解包并启动。
- 只编译用 `bun run build`。只启动用 `bun run start` 或双击根目录的 `Arc.lnk`。固定运行目录为 `.lab/release/Arc`。旧构建归入 `.lab/archive/`，不再按功能创建启动目录或额外快捷方式。不要在归档目录里继续开发。
- 切换构建前确认本项目 Arc 已退出，不强制结束用户的进程。用户要求后台工作时只做无窗口验证，不拉起桌面应用、不控制用户的键鼠、不采集真实屏幕。明确记录未复测的交互。
- 修改代码后执行 `bun run format`，人工复查后执行 `bun run check` 和 `bun run test`。改动截图时加跑 `bun run test:selection`。桌面改动和版本交付均需执行 `bun run build`，核对解包版本和固定入口。

## 工程和公开范围

- 保持 TypeScript 类型安全、模块边界及 Cordis 插件生命周期。关键函数上方写简短中文说明，异步复查和清理顺序在代码附近解释。UTF-8、LF、两空格缩进。按意图分段，控制流带大括号。
- 模型请求与工具授权分离。手动截图松手后显示工具栏，确认后仅把选区回填到提问框，用户在聊天框发送才上传。单次看屏和后台观察分别授权。验证默认用合成数据。
- README、更新记录和公开 Wiki 随版本更新。站点只构建 `docs/wiki/`。不要提交私密配置、真实截图、对话、凭据、本地设计记录、编译产物或测试输出。
