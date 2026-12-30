# 参与开发与文档维护

## 从源码开始

使用 Git 克隆 [Arc 仓库](https://github.com/L1rics06/Arc)，在根目录使用 Bun 1.3.14。演示和测试使用合成数据，无需模型密钥。

```powershell
bun install --frozen-lockfile
bun run demo
bun run demo:data
bun run test
```

Arc 使用 TypeScript 和 Bun。Electrobun 托管 Windows 窗口，Cordis 管理插件的挂载和回收。**桌面问答和会议演示有各自的入口。** 调整聊天回答从 `src/chat/` 开始，调整会议草稿的能力选择从 `src/agent.ts` 开始。

## 版本和构建

在 Windows x64 上使用 PowerShell 7。在托盘退出正在运行的 Arc，执行 `bun run dev` 可编译、解包并启动。只需编译时执行 `bun run build`，只需运行时执行 `bun run start` 或双击仓库根目录的 `Arc.lnk`。构建脚本把上一版归入 `.lab/archive/`，把新版本装入固定的 `.lab/release/Arc`。

每个可独立交付的功能对应一个版本。版本号以 `package.json` 为准，[更新记录](https://github.com/L1rics06/Arc/blob/main/CHANGELOG.md)随应用打包并显示在「设置 → 关于」。

| 变更 | 选择一条升号命令 |
| --- | --- |
| 新增功能 | `bun run bump minor "功能说明"` |
| 单独发布修复 | `bun run bump patch "修复说明"` |
| 已确认的不兼容变更 | `bun run bump major "迁移说明"` |

一次版本只执行一次升号。补全更新列表后运行 `bun run version:check`，按下文验证，确认解包版本正确。每个版本单独提交，提交后运行 `bun run version:tag` 创建本地带注释的标签。发布时明确推送该提交和对应的 `vX.Y.Z` 标签，不覆盖已有标签。调试和重复构建不会自动升号。

### Windows 托盘中文菜单

Electrobun 1.18.1 首次下载的 Windows 宿主使用 ANSI 菜单接口，在部分系统上可能显示乱码。需要 Unicode 菜单时，先完成一次普通构建，安装 Visual Studio 2022 C++ 工具、Windows SDK、CMake 和 Ninja，再运行 `pwsh scripts/build-electrobun-patch.ps1 -Install` 和 `bun run build`。补丁只替换本机依赖中的宿主 DLL，重新安装依赖后可能需要重新应用。

<a id="modules"></a>
## 按改动找源码和测试

| 要改什么 | 先读这些文件 | 对应测试 |
| --- | --- | --- |
| 窗口、快捷键、布局 | [桌面入口](https://github.com/L1rics06/Arc/blob/main/src/desktop/index.ts) · [页面事件](https://github.com/L1rics06/Arc/blob/main/src/desktop/client.ts) · [布局](https://github.com/L1rics06/Arc/blob/main/src/desktop/layout.ts) | [桌面](https://github.com/L1rics06/Arc/blob/main/tests/desktop.test.ts) |
| 设置、模型切换 | [设置](https://github.com/L1rics06/Arc/blob/main/src/desktop/settings.ts) · [设置界面](https://github.com/L1rics06/Arc/blob/main/src/desktop/settings-view.ts) | [设置](https://github.com/L1rics06/Arc/blob/main/tests/settings.test.ts) |
| 草稿、前文、取消回答 | [会话](https://github.com/L1rics06/Arc/blob/main/src/chat/session.ts) · [问答 Agent](https://github.com/L1rics06/Arc/blob/main/src/chat/agent.ts) | [对话](https://github.com/L1rics06/Arc/blob/main/tests/chat.test.ts) |
| 接入模型、处理流式响应 | [模型接口](https://github.com/L1rics06/Arc/blob/main/src/chat/contracts.ts) · [适配器](https://github.com/L1rics06/Arc/blob/main/src/providers/model.ts) · [事件流](https://github.com/L1rics06/Arc/blob/main/src/providers/sse.ts) | [模型服务](https://github.com/L1rics06/Arc/blob/main/tests/providers.test.ts) |
| 手动截图、工具开关 | [截图插件](https://github.com/L1rics06/Arc/blob/main/src/plugins/screenshot.ts) · [工具宿主](https://github.com/L1rics06/Arc/blob/main/src/desktop/tools.ts) | [装卸](https://github.com/L1rics06/Arc/blob/main/tests/desktop.test.ts) · [附件](https://github.com/L1rics06/Arc/blob/main/tests/chat.test.ts) |
| 会议插件、授权与换版 | [规划器](https://github.com/L1rics06/Arc/blob/main/src/agent.ts) · [运行时](https://github.com/L1rics06/Arc/blob/main/src/runtime/index.ts) · [内置注册表](https://github.com/L1rics06/Arc/blob/main/src/runtime/builtins.ts) | [授权与回收](https://github.com/L1rics06/Arc/blob/main/tests/core.test.ts) · [换版](https://github.com/L1rics06/Arc/blob/main/tests/versions.test.ts) |
| 日程、提醒与恢复 | [数据契约](https://github.com/L1rics06/Arc/blob/main/src/data/contracts.ts) · [Data Core](https://github.com/L1rics06/Arc/blob/main/src/data/index.ts) | [持久化](https://github.com/L1rics06/Arc/blob/main/tests/data.test.ts) |

<a id="selection"></a>
## 跟一次截图提问读代码

1. **选择工具。** [桌面入口](https://github.com/L1rics06/Arc/blob/main/src/desktop/index.ts)把宿主提供的 [capture](https://github.com/L1rics06/Arc/blob/main/src/desktop/capture.ts) 传给截图插件。页面只能请求已挂载的工具，不能指定任意文件或图片地址。
2. **接收选区。** 工具宿主把窗口和插件的取消信号合并，等待选区返回。返回后再次核对实例和信号，校验 PNG，再把附件交给会话。用户点「完成」只回填图片。
3. **发送问题。** 用户按回车后，[会话](https://github.com/L1rics06/Arc/blob/main/src/chat/session.ts)核对当前版本，组合问题、附件和所选前文。[问答 Agent](https://github.com/L1rics06/Arc/blob/main/src/chat/agent.ts)读取模型的文字流。只有完整问答才进入历史，后续追问不自动重发图片。

**为什么要再次核对实例？** 用户可能在选区返回前关闭截图，再开启同名工具。此时工具 ID 一样，旧实例已经失效。只判断开关状态，已取消的图片就可能重新出现在输入框里。[装卸测试](https://github.com/L1rics06/Arc/blob/main/tests/desktop.test.ts)覆盖了这个顺序。

## 扩展插件的约定

先选择与需求相符的契约。桌面选区和会议订阅分别由不同的宿主管理。

- **桌面选区**　遵循 [SelectionTool](https://github.com/L1rics06/Arc/blob/main/src/contracts.ts)。由用户触发，使用 `screen.selection` 权限，返回 PNG 字节，取消时可返回 `undefined`。新权限或输出类型需要同步修改宿主校验和测试。
- **会议订阅**　参考[会议插件](https://github.com/L1rics06/Arc/blob/main/src/plugins/meeting.ts)和[演示入口](https://github.com/L1rics06/Arc/blob/main/src/demo.ts)。规划器选择能力和版本，宿主签发一次性凭据，运行时在启动和写入前核验。插件只提议草稿。[数据演示](https://github.com/L1rics06/Arc/blob/main/src/demo-data.ts)另行模拟确认并写入日程。

设计新能力时，先用一个具体场景回答下面四个问题。

| 检查项 | 在代码和测试中说明 |
| --- | --- |
| 职责 | 哪个宿主负责启停？已有能力能否复用？ |
| 契约 | 谁提供输入、校验输出、选择实现和版本？ |
| 授权 | 读取、外发和保存分别需要什么许可？拒绝或撤权后如何停止？ |
| 回收 | 谁释放订阅、计时器和临时附件？重启或换版后怎样挡住迟到结果，并保留已确认的成果？ |

为改动覆盖正常路径和至少一个相关失败场景，例如重复启用、执行中取消或旧版本迟到。Cordis 管理生命周期，同进程插件仍需受信。模型输出和插件声明都不能自行授予权限。

## 提交修改

在自己的分支上复现问题，补充回归测试，再修改实现。运行 `bun run format` 后检查差异，再运行 `bun run check` 和 `bun run test`。桌面改动还需按 [Windows 启动步骤](../desktop/windows.md#run)构建验证。向主分支发起 PR，说明问题、解决方式、权限影响、验证结果和未测项。只提交合成样本，避免上传密钥、私人对话和原始截图。

## 维护 Wiki

公开页面在 `docs/wiki/`，目录顺序由 `mkdocs.yml` 管理。新增页面应在导航和相关主题页都能找到。用 Python 3.12 创建虚拟环境，在仓库根目录运行以下命令。

```powershell
python -m pip install -r requirements-docs.txt
python -m mkdocs build --strict
python -m mkdocs serve
```

## 状态变化

草案 → 待评审 → 已接受、暂缓或拒绝。采用新方案时保留原决定的编号和否决原因，写明替代关系。用户确认和实验验证是两件事。实测满足技术条件不会自动扩大产品范围或用户授权。

新增文档应能从总索引或所属主题页到达，页首提供返回总索引的链接。使用相对链接、UTF-8 与中文正文。阅读时即使不渲染图表，也应能通过相邻段落和表格理解关键结论。

## 设计草案模板

| 字段 | 填写要点 |
| --- | --- |
| 编号、状态、关联决定 | 这次要决定什么，哪些内容不在范围内 |
| 用户场景与反例 | 至少包含一次取消、错误或例外 |
| 现有方案与最小改变 | 为什么不能仅用已有能力，代价在哪里 |
| 契约与所有权 | 谁提供输入、谁可以写入、谁负责结束 |
| 权限与数据 | 目的、生命周期、删除、恢复和不可逆影响 |
| 验收与失败 | 硬性限制、评价方式、降级和回退 |
| 未决项 | 哪些需要产品选择，哪些需要实验回答 |

## 试验记录模板

| 字段 | 填写要点 |
| --- | --- |
| 日期、负责人、范围 | 关联决策或 RFC，记录环境与版本 |
| 假设 | 期望改善什么，哪些结果会推翻假设 |
| 基线与候选 | 唯一改变的因素，无法控制的因素 |
| 数据与授权 | 来源、是否合成、样本量、切分方式、保留期限 |
| 指标 | 分子、分母、单位、缺失值、保护条件和停止条件 |
| 结果 | 配对数据或原始采样位置、失败样本、置信限制 |
| 决定 | 继续、放弃、重做或回退及其理由，谁批准了改变 |
| 复查 | 复查时间、依赖升级或用户撤回后的动作 |

没有执行实验时，结果栏应明确写“未执行”。真实评测数据留在受控位置，文档只记录必要的脱敏统计。
