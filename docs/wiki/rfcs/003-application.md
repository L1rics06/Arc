# RFC 003　Arc 如何接话、主动搭话和按时提醒

**第二版 · D14 已采纳架构 · Phase 2 进行中。** 依据 [D09、D12～D14 和 P12～P14](../project/decisions.md)，结合[首轮场景评议](../cases/interface-analysis.md)。下图展示目标调用方式，当前能运行的部分见[实现边界](#status)。

| 从用户的角度看 | 第一个调用 | 谁决定下一步 |
| --- | --- | --- |
| [截图提问，换到桌宠续聊](#ask) | 桌面 → 应用 `submit` | Agent 回答或追问。应用保留同一会话 |
| [观察、主动搭话、安静半小时](#trigger) | 受信宿主 → 应用 `onTrigger` | 应用先检查是否允许，Agent 可跳过，展示前再检查 |
| [记住一个偏好，再撤回](#memory) | 受信交互 → 应用 `decide` | 用户决定是否保留，记忆服务负责来源与撤回 |
| [从群消息创建一条提醒](#confirm) | 用户 → 应用 `submit`、`reply` | Agent 澄清目的，Runtime 核验预览，Data 保存确认结果 |
| [通知时段冲突，提前一次提醒](#availability) | 应用 → Runtime `availability` | 应用按规则选时间，Runtime 执行，Data 防重复 |

[模块分工](#modules) · [完整接口草案](#contracts) · [故障走查与未决项](#status)

<a id="modules"></a>
## 一、谁可以调用谁

**应用层有两个入口。** 快捷面板与桌宠的交互控件使用同一个 `AppSession`。只有受信宿主持有内部的 `TriggerSink`，用于提交观察线索、条件变化和计划唤醒。两条路径都由应用层协调。

```mermaid
flowchart TB
  UI["快捷面板 · 桌宠交互控件"] -->|AppSession| App["应用层"]
  Host["受信宿主 · 观察与唤醒"] -->|TriggerSink.onTrigger| App
  App -->|decide| Agent["Agent Core"]
  Agent -->|generate| Model["模型适配器"]
  App -->|清单 · 时段 · 预览 · 执行| RT["Runtime Core"]
  RT -->|受限作用域| Plugin["观察 · 通知 · 渲染插件"]
  RT -->|核验后提交| Service["受信日程与记忆服务"]
  App -->|按用途读取| Service
  Service -->|绑定范围的读写| Data["Data Core"]
```

箭头表示调用方向。启动入口组装接口，应用层、Agent 和 Runtime 依赖契约，彼此不导入具体实现。宿主把插件回调转换成已验证的事件。渲染插件只拿展示所需内容，不能持有会话、授权凭据或触发入口。

| 模块 | 负责回答的问题 | 可见范围 |
| --- | --- | --- |
| 应用层 | 这次是用户提问、一次互动机会，还是到点执行？ | 会话、输入修订、预览引用、打扰设置和任务进度 |
| Agent Core | 该回答、追问、提议行动，还是保持安静？ | 获准的本轮上下文和只读清单，不能签发凭据 |
| Runtime Core | 能力何时可用？现在是否允许执行？ | 插件版本、权限、任务代次、资源和回收动作 |
| Data Core | 哪些已发生、哪个版本有效、下一次何时执行？ | 通过用户与项目绑定的业务接口读写。已确认成果独立于插件实例 |
| 受信宿主 | 事件由谁产生？用户实际确认了什么？ | 校验窗口、设备和来源，绑定权限与期限，调度唤醒 |

**两个 `decide` 的区别**　`AgentCore.decide` 只给建议。`AppSession.decide` 只接收用户对特定预览的选择。签发一次性凭据由受信宿主负责。

**启动与退出**　启动入口创建数据服务、授权服务和插件清单，把受限接口注入 Runtime。应用拿到 Runtime、Agent 和按用途读取数据的接口后，再分别向界面和宿主交出两个入口。退出时先停止接收事件，再中止在途交互、回收插件，最后关闭数据服务。进程内边界仅适用于受信代码。

<a id="ask"></a>
## 二、截图问一句，再从桌宠接着聊

你截了两张风景照，问“为什么右边的山看起来更近？”随后关掉快捷面板，点开桌宠问“用手机怎么试？”

```mermaid
sequenceDiagram
  participant U as 面板或桌宠
  participant A as 应用层
  participant R as Runtime
  participant G as Agent
  participant M as 模型适配器
  U->>A: submit(问题, 选区引用)
  A-->>U: 会话 S 内的回合 T1
  A->>R: catalog(本轮范围)
  R-->>A: 只读能力清单
  A->>G: decide(获准上下文, 清单, 信号)
  G->>M: generate(允许发送的内容, 信号)
  M-->>G: 流式结果
  G-->>A: delta 多次，最后 answer
  A-->>U: 通过 observe 推送快照
  U->>A: 面板取消订阅
  U->>A: 桌宠订阅同一会话 S
  A-->>U: 当前快照与未完成任务
  U->>A: submit(用手机怎么试)
  A-->>U: 同一会话 S 内的回合 T2
  A->>G: decide(新问题与获准的前文)
  G-->>A: 接着上次的比较回答
```

- **选区**　用户手动框选，受信桌面生成有期限的引用。应用校验用途、目标模型和外发范围。原图已释放时只用仍获准的前文，确需图片就请用户重选。手动截图无需开启定期观察。
- **关窗**　后台继续开启时，即使在第一段回答返回前关闭面板，也只解除订阅。桌宠重新订阅拿到最新快照。点击“停止”才调用 `cancel(T1)`。首版目标仅覆盖同一进程，后台继续可配置。
- **切换云端**　本地模型失败时，应用先展示目标、文字、附件和附带上下文。用户删减后重建外发预览，单独确认后适配器再核验。拒绝时保留本地输入，不调用云端。普通问答无需启动工具或写入长期记忆。

<a id="trigger"></a>
## 三、它想搭话时，你刚好说“安静半小时”

假设你另外启用了定期观察和主动互动。经授权的观察插件发现你又在比较两张风景照。**采样周期只决定何时检查，开口时机由另一套规则决定。**

```mermaid
sequenceDiagram
  participant H as 受信宿主
  participant A as 应用层
  participant G as Agent
  participant R as Runtime
  participant P as 桌宠插件
  H->>A: onTrigger(观察线索 E7, 信号)
  A->>A: 核验来源、去重与打扰限制
  alt 不满足条件
    A-->>H: ignored，结束
  else 值得考虑
    A-->>H: accepted，返回回合编号
    A->>G: decide(获准线索与相关前文)
    alt 没有值得说的内容
      G-->>A: skip
    else 想起上次的摄影话题
      G-->>A: suggest(要试试上次那个小实验吗)
      A->>A: 复查安静设置和观察授权
      opt 线索仍有效且允许打扰
        A->>R: prepare 与 start，沿用有效互动授权
        R->>P: 展示前再核对，显示一句话
      end
    end
  end
```

**观察之前**　启动观察需要独立授权。Runtime 按范围装载插件，采样前检查来源、锁屏和暂停状态。原始像素默认不留存。宿主核对插件代次后只传短期线索引用。网页内容不能当作指令。未经允许，不把线索发给外部模型。

**安静立即生效**　用户点击安静控件，或通过 `submit` 表达明确时长。应用先更新主动互动的截止时间和设置修订，再中止相关回合，并按代次取消已排队的展示。若旧建议刚好返回，Runtime 在展示前发现修订过期，直接丢弃。半小时后重新判断新线索，不补播积压内容。

**四个独立开关**　安静期间仍能主动提问。暂停观察会停止采样并废弃在途线索。关闭桌宠只释放渲染资源。已确认提醒遵循单独的通知设置，不能擅自绕过用户的全局静音。

<a id="memory"></a>
## 四、“以后讲摄影，先用手机举例”

| 时机 | 调用与返回 |
| --- | --- |
| 明确记住 | 应用让 Runtime 为偏好生成预览，注明内容、范围、来源和撤回方式。用户通过 `AppSession.decide` 确认，Runtime 核验后委托记忆服务写入 Data，返回条目标识与修订 |
| 下次提问 | 应用向记忆服务请求本轮获准片段，只把相关偏好放入 `TurnContext`。Agent 可据此举例，桌宠渲染器拿不到用户画像 |
| 只是观察到相似行为 | 经授权才形成待复核的候选，集中展示。不能凭几次停留就断定用户偏好，也不主动弹窗要求确认 |
| 删除证据或撤回偏好 | 记忆服务停止使用相应条目，标记受影响候选并重查其他来源。应用让旧上下文失效，后续提问不再带入已撤内容 |

这条路径沿用[记忆设计](../learning/memory.md)和[权限边界](../core/trust.md)。当前 Data Core 只有日程相关业务接口，表中的记忆操作尚待定义。

<a id="confirm"></a>
## 五、从“帮我处理一下”到一条已确认的提醒

```mermaid
sequenceDiagram
  participant U as 用户界面
  participant A as 应用层
  participant G as Agent
  participant R as Runtime
  participant D as 日程服务与 Data
  U->>A: submit(选中的群消息)
  A->>G: decide(本轮上下文, 清单, 信号)
  G-->>A: clarify(建日程、设提醒还是提取时间)
  A-->>U: 展示追问
  U->>A: reply(同一回合, 修订, 建日程并提前半小时提醒)
  A->>G: decide(更新后的上下文)
  G-->>A: propose(16 点会议，15 点半提醒)
  A->>R: prepare(范围, 单次创建动作, 信号)
  R-->>A: 冻结预览 P1
  A-->>U: 展示日期、时区、项目和提醒时间
  U->>A: decide(本轮, P1, confirm)
  A->>R: start(P1, 宿主核发的凭据, 信号)
  R-->>A: Run，立即可按代次取消
  R->>D: schedules.create(已核准的日程)
  D-->>R: 日程标识、修订与操作回执
  R-->>A: 业务结果与清理结果
  A-->>U: 已保存，显示当前安排
```

这里的 `reply` 只补充当前问题。若项目不明确，先追问项目，再按需申请访问。用户只想提取时间时可直接回答。只有持续监听能力时应说明缺少单次操作，不能悄悄启动群监听。

若用户后来明确说“这个群不用管了”，应用定位来源，Runtime 停掉该订阅，草稿服务清掉该群未确认项，已确认日程留在 Data。普通插件卸载不会触发这条删除规则。当前草稿仍缺群来源和定向清理操作。

<a id="availability"></a>
## 六、15:30 可能无法通知，为什么能在 15:15 提醒？

会议在 16:00 开始，用户希望提前半小时收到提醒。假设允许最多再提前 15 分钟，且只授权了本机通知。15:00，宿主已知唯一渠道在 15:20 至 15:40 不可用。下面选 15:15 只是一次符合规则的演示。

```mermaid
sequenceDiagram
  participant H as 受信宿主
  participant A as 应用层
  participant R as Runtime
  participant D as 日程服务与 Data
  participant N as 通知插件
  H->>A: onTrigger(通知条件变化)
  A-->>H: accepted，开始重查
  A->>D: schedules.get(会议标识)
  D-->>A: 原定 15:30，计划第 1 版
  A->>R: availability(范围, 本机通知, 区间)
  R-->>A: 15:15 可用，15:30 不可用，附依据和期限
  A->>R: prepare 与 start，按获准规则调整本次计划
  R->>D: 校验旧版，保存 15:15 和原因
  D-->>R: 计划第 2 版，仍保留原定时间
  R-->>A: 新版已提交
  A->>H: 按第 2 版安排唤醒
  H->>A: 15:15 onTrigger(计划到点)
  A-->>H: accepted，尚未投递
  A->>R: 复核当前可用性与投递授权，启动通知
  R->>D: delivery.claim(核对日程及计划修订)
  D-->>R: acquired 为真
  R->>N: 按领取标识尝试投递
  N-->>R: 返回送达凭据
  R->>D: delivery.resolve(原领取标识, 已送达)
  H->>A: 15:30 onTrigger(旧计划到点)
  A->>D: 查询当前计划
  D-->>A: 已换版且已送达
  A-->>H: ignored，旧计划失效
```

**这里不需要调用模型。** 已确认的提醒由确定性规则处理。创建、改期、设备状态或授权变化都可以引发重算。宿主重启后用 `schedules.list()` 重建有效唤醒，并用 `delivery.unconfirmed()` 找回需要核对的结果。

| 在决策当时掌握的证据 | 怎样处理 |
| --- | --- |
| 目标时段已知不可用，允许范围内有可用时间 | 按已授权规则调整本次投递，记录依据和计划版本。若无调整授权，只给出建议 |
| 仅知道设备偶尔休眠，未来状态未知 | 保留原计划，不猜测恢复时刻。到点重新检查。依据过期时重新查询 |
| 15:40 才首次发现错过了 15:30 | 无法提前。暂按不自动补发处理，是否仍在会前补发待定。当前数据没有会议结束时间 |
| 已经发起通知，未收到回执 | 保持待核对，不能按“没有发过”再次领取。确认未送达后再按授权和时效决定是否重试 |
| 条件恢复、计划被取消或出现更新版本 | 未投递时重新评估。旧回调即使绕过应用层初筛，也必须在领取时被拒绝。已经送达的同一次提醒不能再排队 |

**Data Core 需要扩展的部分**　目前仅有 `remindAt`，`due()` 只找已到点的项，`claim()` 会拒绝提前领取。建议保留原定时间，另存 `plannedAt`（本次执行时间）、`planRevision`（计划修订）和调整原因。调整操作在同一事务内核对日程修订、计划修订和投递状态，再写入新计划与历史。查询和领取按有效时间判断。调整计划不能改动会议开始时间、抹掉待核对结果或重置已送达状态。

<a id="contracts"></a>
## 七、接口草案

三个原接口继续保留。应用层另向宿主提供一个内部接口 `TriggerSink`，Runtime 增加 `availability`。Data Core 沿用[受限业务接口](../core/data-core.md)，不对窗口公开。下面是评审用 TypeScript 签名，省略通用标识、校验器和传输实现。

### 1. 界面与 Agent

```ts
interface AppSession {
  /** 发起一轮提问。选区通过临时引用传递。 */
  submit(input: UserInput): TurnId;
  /** 只补充指定修订的追问。 */
  reply(turn: TurnId, revision: number, text: string): void;
  /** 接收对当前预览的决定。编辑后必须生成新预览。 */
  decide(turn: TurnId, preview: PreviewId, choice: PreviewChoice): void;
  /** 中止本轮，已有运行实例时同时请求清理。 */
  cancel(turn: TurnId): Promise<void>;
  /** 先返回当前快照，再连续推送。返回值只解除订阅。 */
  observe(listener: (snapshot: SessionView) => void): () => void;
}

type PreviewChoice = "confirm" | "reject" | { edit: AllowedEdits };

interface AgentCore {
  /** 根据输入来源和已授权内容提出下一步，不能批准操作。 */
  decide(
    input: TurnContext,
    catalog: readonly CapabilityView[],
    signal: AbortSignal,
  ): AsyncIterable<AgentEvent>;
}
```

- `SessionView` 含会话编号、递增序号、草稿和每轮状态。窗口丢弃旧序号。界面订阅 `observe` 只读这些快照，无法开启屏幕观察。
- `TurnContext` 含输入来源、回合与修订、获准内容、参考时刻和时区。用户输入可产生多个 `delta`，正常结束恰有一个 `answer`、`clarify` 或 `propose`。主动互动只允许 `skip` 或 `suggest`，不直接展示流式片段。建议不能授权外发、写入或操作工具。
- `AllowedEdits` 仅包含该预览允许编辑的字段。目的地、附件或输入变化会废止原确认。模型外发预览由受信模型调用流程验证，工具预览由 Runtime 验证，两者不能互换。

### 2. 受信宿主 → 应用层

```ts
interface TriggerSink {
  /** 只接收宿主校验过的事件，返回接收结果，不等待模型或投递完成。 */
  onTrigger(event: HostTrigger, signal: AbortSignal): Promise<TriggerReceipt>;
}

type HostTrigger = {
  readonly eventId: string;
  readonly source: SourceRef;
  readonly occurredAt: number;
  readonly expiresAt: number;
} & (
  | { kind: "observation"; hint: HintRef }
  | { kind: "availabilityChanged"; capability: CapabilityId }
  | { kind: "reminderDue"; scheduleId: string; planRevision: number }
);

type TriggerReceipt =
  | { status: "accepted"; turn: TurnId }
  | { status: "ignored"; reason: "duplicate" | "expired" | "blocked" | "stale" };
```

| 字段或行为 | 约定 |
| --- | --- |
| `source` | 宿主绑定来源、用户、项目、用途、实例代次和授权范围。界面、插件、模型均不能自行构造有效来源 |
| `eventId` | 同一来源重试沿用同一标识。在有效期内去重，重复事件不重复启动。涉及投递还要用 Data 的持久回执防重 |
| `occurredAt / expiresAt` | 事件发生与失效时刻。线索超时就放弃，唤醒事件过期时仍保留底层日程供恢复检查 |
| `hint` | 有期限的最小线索引用。锁屏、来源切换、撤权或暂停时失效。原始图像和凭据不进入事件 |
| `accepted` | 只表示应用接手了这一轮。内部回合无需生成聊天消息。取消信号和撤权继续约束后续工作 |

应用按宿主绑定的范围列出受影响的有效计划，逐项重查，图中仅展示其中一条。设备回调、插件和定时器都不能直接确认用户预览。无效来源拒绝接收，不返回其他项目是否存在。

### 3. 应用层 → Runtime

```ts
interface RuntimeCore {
  /** 列出本范围可发现的能力及版本，不加载插件。 */
  catalog(scope: TaskScope): readonly CapabilityView[];

  /** 查询指定能力的可用时段，不预订资源或执行动作。 */
  availability(
    scope: TaskScope,
    capability: CapabilityId,
    interval: Interval,
    signal?: AbortSignal,
  ): Promise<Availability>;

  /** 校验动作并冻结预览。 */
  prepare(scope: TaskScope, action: Action, signal: AbortSignal): Promise<Preview>;
  /** 接单时消费一次性凭据并返回可取消的实例。 */
  start(preview: PreviewId, ticket: Ticket, signal: AbortSignal): Promise<Run>;
  /** 查询指定代次，不能误读同名新实例。 */
  inspect(generation: Generation): TaskSnapshot | undefined;
  /** 先阻断新提交，再清理资源。 */
  cancel(generation: Generation): Promise<Cleanup>;
}

type Interval = { from: number; until: number };

interface Availability {
  readonly checkedAt: number;
  readonly validUntil: number;
  readonly windows: readonly (Interval & {
    state: "available" | "unavailable" | "unknown";
    reason: string;
  })[];
}
```

**怎样读一次返回值**　例如 15:00 查询本机通知在 15:15 至 15:40 的时段。以下时间用本地时钟展示，接口统一使用 Unix 毫秒，区间含起点、不含终点。

| `from` | `until` | `state` | `reason` |
| --- | --- | --- | --- |
| 15:15 | 15:20 | available | 渠道可用，允许通知 |
| 15:20 | 15:40 | unavailable | 该时段渠道已计划停用 |

- 返回窗口按时间排列、无重叠并覆盖查询区间。证据不足的区段填 `unknown`。原因只返回获准查看的摘要。范围越权、非法区间或已中止的请求直接拒绝。
- `checkedAt` 是本次评估时刻，`validUntil` 是依据的复查期限。即使查到未来可用，也要在条件变更、到期或实际执行前重新核验。能力存在、预计可用和获准执行分别判断。
- `Action` 固定能力 ID、版本、路由代次与参数。Runtime 根据真实清单复核，不能接受模型提供的身份或凭据。`Preview` 绑定用户、项目、本轮修订、操作标识、权限、目标数据版本与期限。
- `Ticket` 由受信宿主按用户确认或有效的既有规则签发，只能消费一次。无对应授权就停止或请求确认。`Run` 返回实例代次、进度订阅和完成结果。业务结果与清理结果分别展示。

<a id="status"></a>
## 八、实现边界与验收

| 已有代码 | 设计稿新增、尚未实现 |
| --- | --- |
| [桌面面板](https://github.com/L1rics06/Arc/blob/main/src/desktop/panel.ts)通过[会话](https://github.com/L1rics06/Arc/blob/main/src/chat/session.ts)直发用户文字和手动选区，可选查看范围，由[模型适配器](https://github.com/L1rics06/Arc/blob/main/src/providers/model.ts)流式回答 | 桌宠、跨入口续问、观察、主动互动与记忆路径。当前问答只实现对话所需的接口子集 |
| [Runtime](https://github.com/L1rics06/Arc/blob/main/src/runtime/index.ts)可按代次取消、换版与卸载，启动时仍会调用规划器 | 按清单独立复核，接单即返回句柄，时段查询、条件变化与通知插件 |
| [Data](https://github.com/L1rics06/Arc/blob/main/src/data/index.ts)有日程、历史和领取回执。[演示](https://github.com/L1rics06/Arc/blob/main/src/demo-data.ts)用合成数据跨进程恢复 | 分离原定与实际时间、调整计划、真实设备唤醒和实际投递 |

**验收目标**　首轮实测范围见 [Phase 2](../phases/phase2.md)。未接入的路径仍需验证。

1. 未开观察时也能选区提问。面板关掉后，桌宠在同一会话看见进度。取消后迟到的片段不能恢复回合。
2. 模拟两次 E7 和一次撤权，最多启动一次判断。中途安静后即使建议迟到也不展示，不形成长期记忆。
3. 模型转云端时删去图片，旧预览、旧凭据都不能发送。新请求只含再次确认的字段。
4. 15:15 已确认投递，15:30 的旧回调不能再发。若 15:15 发出后进程退出且结果未知，恢复后只核对。若事先未知，不能利用 15:40 的事后信息提前决策。
5. 用户改动预览或插件换版后，旧确认不能启动新动作。已启动任务遵守[版本固定规则](002-scopes.md)。清理失败时隔离故障版本，保留已确认成果。第 09 题换版后的具体交互仍开放。

**待评审**　关闭后台继续后暂停还是停止，安静期间是否同时暂停观察，允许提前多久，以及事后发现漏提醒时是否补发。本文只给出设计方案，不改变设备权限或产品设置。
