# 阶段 2C 开发与验收计划 · 新消息与事件同步

**交付目标**　用户在实时对话和重新打开的历史中能识别六类新消息，能看到工具进度、模型变更和警告。其他客户端回退或删除会话后，当前窗口能同步，旧请求不会把已移除的内容带回来。

**基线**　沿用阶段 1、2A、2B 的 [Codex CLI 0.179.0](https://github.com/openai/codex/releases/tag/rust-v0.179.0)。以该版本导出的实验及常规类型、对应源码和隔离探针为准，参考 [App Server 文档](https://learn.chatgpt.com/docs/app-server) 和[仓库协议清单](app-server-events.md)。不把其他版本的字段或行为混入验收。

**范围**　仅新增 B 的 6 类 `ThreadItem` 和 C、D、E 合计 9 个通知。复用现有请求和 UI。动态工具只展示调用记录，不注册或执行 `item/tool/call`。不新增图片生成或下载服务、代理控制面板、回退或删除按钮、设置写入、通用协议生成器。其余缺失方法、CI、依赖升级与发版留在本轮之外。

## A　固定基线，先构造失败样本

- 阅读 `AGENTS.md`、`.codex/skills/app-server-events-sync/SKILL.md`、`docs/app-server-events.md` 及 2A、2B 的验收约束。记录分支、HEAD、暂存区、工作区和未跟踪文件。保护已有改动及本计划，禁止 reset、stash、提交或推送。
- 在临时工作目录、临时 HOME 和 CODEX_HOME 下运行 `codex --version` 和 `codex app-server generate-ts --experimental --out <临时目录>`。对照 `v2/ThreadItem.ts`、`ServerNotification.ts` 和各载荷类型。若同级源码缺失或版本不符，使用目标发布标签。不要替换全局 CLI、读取用户真实会话或令牌、启动付费推理。不要提交生成目录。
- 对照 `src/utils/appServerEvents.ts` 和 `src/features/app/hooks/useAppServerEvents.ts` 两处路由，以及 `src/utils/threadItems.conversion.ts` 的实时和历史入口。为 B 至 E 建立最小合成样本。先复现新消息被丢弃、进度无更新、旧分页响应在会话失效后返回三种场景。每组先跑定向测试，再实现并复测。
- **验收**　逐项列出 6 类消息和 9 个通知的字段、消费位置及预期表现。区分通知、带请求 ID 的服务端请求和历史记录。方法名相似不能作为兼容证据。

## B　实时和历史共用消息转换

在 `src/types.ts` 和 `src/utils/threadItems.conversion.ts` 定义最小展示数据。核对 `useThreadItemEvents.ts`、`threadItemEventHelpers.ts`、`threadItemsSlice.ts`、`threadHistory.ts` 和 `MessageRows.tsx`。优先复用工具行、现有分组和设计系统。保留工作区、线程、轮次与条目身份，保证开始、完成、历史重复出现时只保留一条。

| 消息 | 最低交付与降级规则 |
|---|---|
| `subAgentActivity` | 显示 `kind` 的 started、interacted、interrupted、completed 和可辨认的代理信息。用 `agentThreadId` 关联已知可见会话，缺失时只显示文本。不得由活动事件推断直接父子关系、恢复隐藏线程或批量拉取子会话。保留旧协作工具行。 |
| `dynamicToolCall` | 展示命名空间、工具名、状态、成功或失败和有限的结果摘要。处理空结果、文本、图像与音频。媒体显示类型和数量，不加载任意 URL，不展开原始参数。 |
| `imageGeneration` | 显示状态、失败原因和结果提示。区分 `result` 与 `fileId`，兼容可选 `savedPath`。为有大小上限且可验证格式的内联位图提供预览，覆盖正常和超限样本。引用、无效数据或不支持格式显示可理解的占位说明。不得把远程路径交给本机打开或自动请求外部资源。 |
| `hookPrompt` | 用独立说明展示片段数，不展示原始提示词，不计为用户发言，不触发重发、自动命名或输入请求。 |
| `sleep` | 展示合法的 `durationMs`。缺值或非法时显示通用等待说明，不启动倒计时或改变轮次状态。 |
| `functionCallOutput` | 展示名称及输出类别或数量，覆盖字符串、数组、文件引用和加密内容。不得直接展示原始输出、密文或媒体数据。 |

**验收**　每类至少覆盖实时和历史两条路径，检查最终行内容、顺序与去重。历史覆盖分页和旧版完整轮次回退。验证纯完成事件、缺字段、未知类型、重复 ID、跨工作区同名线程。结合 `useThreadEventHandlers.ts` 的 `onAppServerEvent` 检查调试记录，使用哨兵字符串断言新载荷的私密正文、工具参数、媒体和原始设置不进入调试历史。

## C　工具进度与文件变更

- 先在解析层校验字段，再经应用事件路由、线程处理器和 reducer 更新目标行。按工作区、`threadId`、`turnId`、`itemId` 定位。未知目标或类型不符时忽略，不创建幽灵消息。
- `item/mcpToolCall/progress` 仅更新正在运行的 MCP 工具行的最新 `message`。限制长度，重复消息不累积。完成、失败或中断后结束进度展示。
- `item/fileChange/patchUpdated` 使用 `changes` 更新对应文件列表及 diff，复用现有变更解析，连续快照替换旧内容。保留 `item/fileChange/outputDelta` 的输出与 `turn/diff/updated` 的轮次汇总，三者互不覆盖。完成条目给出的最终结果优先。
- **验收**　交错回放两个工具、连续快照、空变更、重复进度、迟到进度和分页返回。断言最终结果不倒退、行数不增长、回看历史时不强制跳到底部。进度不能触发新轮次或发送队列。

## D　通知归属与只读运行状态

| 通知 | 处理规则 |
|---|---|
| `warning`、`configWarning`、`deprecationNotice` | 分别读取 `message` 或 `summary`，复用现有提示 UI。按 `warning.threadId` 区分线程与全局，后两者按连接处理。提示采用有界去重，避免共享进程的多个工作区重复弹出同一警告。不直接输出完整配置、路径或原始详情。 |
| `model/rerouted` | 在对应线程和轮次提示 `fromModel`、`toModel` 和可理解的原因。未知原因有兜底。不得改变下一轮用户选定的模型。 |
| `thread/settings/updated` | 从 `threadSettings` 仅取 `model` 与可空的 `effort`，在对应会话展示当前运行设置。区分未知、清空和显式值。保留尚未发送的选择，不写应用偏好、TOML 或权限策略，不触发设置回写循环。 |

检查 `src-tauri/src/backend/app_server.rs` 的工作区映射、隐藏线程过滤和全局通知分发，以及 `src/services/events.ts` 的订阅。共享逻辑只实现一次，保持 app 和 daemon 一致。检查线程模型元数据与输入框接线，避免混淆单轮改道和会话设置。

**验收**　覆盖共享进程下两个工作区、无线程警告、后台线程、重复通知、断开重连、切换工作区及旧响应。断言提示只到预期位置，用户选择不丢失，配置写入和自动发送调用次数为零。

## E　被动同步会话回退与删除

两个通知都只提供 `threadId`。复用 `useThreadHistory.ts` 的失效机制和分页读取，检查 `threadHistorySlice.ts`、`threadLifecycleSlice.ts`、`useThreads.ts`、`serverRequests.ts` 和 `useQueuedSend.ts`。不得主动调用回退、删除或级联归档 RPC。

- `thread/reverted` 使旧请求和游标失效。当前可见会话重新读取最新一页，以服务端结果替换旧历史，避免普通合并保留已撤销轮次。保留刷新开始后收到的有效新事件。非活动会话标为待刷新，下次打开再读。失败时显示可重试状态，不沿用旧游标，不遍历全部历史。
- `thread/deleted` 移除目标摘要、置顶、预览、历史与运行状态，清理相应映射，安全切换或清空选中项。保留可见子会话并按侧栏规则提升为根。防止旧列表、分页结果或迟到条目复活已删除会话。不得复用会触发归档子会话的回调。
- 两者均隔离失效的审批、输入请求和待发送队列，保留可恢复的未发送文本，不自动发送、转投其他线程或替用户回复请求。其他工作区、隐藏标记与现有列表顺序保持正确。
- **验收**　使用可控异步测试，依次触发加载旧页、回退、刷新、新消息、旧页返回，再单独测试删除时列表和分页并发返回。覆盖重复通知、空历史、刷新失败后重试、非活动会话、同 ID 跨工作区及父会话删除。断言无内容复活、误发、误删或跨工作区污染。

## F　整体验收与停止条件

1. 更新 `docs/app-server-events.md` 的支持与缺失清单、6 类条目的展示限制和未支持的请求。按实际方法集合核对差集，保留现有实验与旧协议说明。仅在用户可见行为需要说明时更新 README。文档只描述当前行为。
2. 用合成事件穿过解析、路由、状态和渲染，至少一组覆盖 app 与 daemon 的事件转发契约。回归阶段 1 的审批、输入与断开清理，2A 的分页、滚动上限及并发保护，2B 的配置隔离、Queue/Steer 和模型选择。
3. 定向测试通过后，在仓库根目录执行以下命令。探针使用隔离数据，设置超时并回收进程。禁止在真实会话上触发回退、删除或付费工具调用。

```bash
npm run typecheck
npm run test
(
  cd src-tauri || exit 1
  cargo check --locked
  cargo test --locked --lib
  cargo test --locked --bin codex_monitor_daemon
  cargo build --locked --bin codex_monitor_daemon
)
node scripts/probe-thread-history.mjs --daemon
node scripts/probe-codex-config.mjs
git diff --check
git status --short
```

**完成定义**　6 类消息均有实时与历史展示证据，9 个通知均有可观察结果及异常路径测试，A 至 F 验收通过且无新增回归即停止。现有探针只证明其实际覆盖的历史和配置行为。罕见事件可用目标协议样本回放验收，必须与真实 CLI、真实 daemon 实测分开报告。遇到阻塞先尝试安全替代路径，继续独立项。未通过项列出具体失败命令、影响与剩余工作，不放宽断言。最终报告本轮净改动、逐项证据、测试结果及未验证边界。保持未提交状态，不启动阶段 3。
