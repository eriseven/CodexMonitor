# 阶段 2A 开发与验收计划 · 会话历史分页

**交付目标**　打开已有会话时只加载最近一页，向上滚动时按需加载更早的内容。刷新、分叉、切换工作区和实时消息并发时，历史不重复、不乱序、不覆盖新消息。桌面应用与远程 daemon 共用同一协议实现。

**范围**　仓库起点为 `902f919`，目标为 [Codex CLI 0.179.0](https://github.com/openai/codex/releases/tag/rust-v0.179.0)。同时覆盖该版本的 `paginated` 和 `legacy` 两种存储格式。开发以实际工作树为准，保留已有修改。先阅读 `AGENTS.md`、`docs/app-server-events.md`、`.codex/skills/app-server-events-sync/SKILL.md` 和 [App Server 历史接口](https://learn.chatgpt.com/docs/app-server)。

仅迁移聊天内容历史。侧栏的 `thread/list` 会话列表分页保持独立。保留现有消息类型和 UI 分组。暂不做代理配置迁移、全量新事件、历史搜索、按需下载附件、离线数据库、跨恢复缓存、虚拟列表重写、CI、发版或阶段 2B/2C。无需支持任意旧版 CLI 或混用不同版本的客户端和 daemon。

## 协议和产品决策

| 场景 | 本阶段行为 |
|---|---|
| 恢复 | 对 `thread/resume` 传 `excludeTurns: true`，正常处理元数据与订阅。空的 `thread.turns` 不能说明历史为空。保留只读元数据的 `thread/read` 用途。 |
| 新格式 | 通过 `thread/turns/list` 读取最近轮次的状态，显式使用 `itemsView: "notLoaded"`。正文从跨轮次的 `thread/items/list` 读取，省略 turnId，解包 `{turnId, item, ...}`。不要为每轮各发一次请求。 |
| 旧格式 | `historyMode: "legacy"` 直接走 `thread/turns/list` 与 `itemsView: "full"`。该格式的 `thread/items/list` 在目标版本返回 `-32601`。若格式未知，优先使用新版路径，明确不支持时转轮次分页。不能把鉴权、超时、空页或普通 RPC 错误当成不支持。 |
| 顺序与游标 | 两个列表都显式指定 `sortDirection: "desc"`。首个请求分别使用恢复结果中同名的 `turnsBackwardsCursor`、`itemsBackwardsCursor`，缺少时从最新页开始。首个锚点包含在结果内。同方向只跟随各自的 `nextCursor`，不解析游标，不使用列表的反向 `backwardsCursor` 继续向前翻页。 |
| 分叉 | `thread/fork` 传 `excludeTurns: true`。只创建一次子线程，在子线程上复用首屏流程。不要假设 fork 会返回 resume 的两个游标。失败后只重试子线程加载，不重复分叉。 |
| 可见范围 | 首选每页 50 个原始 item，legacy 每页 5 个完整 turn，新格式近期状态取 5 个 turn。集中定义常量。保留现有 `chatHistoryScrollbackItems` 上限，默认 200、可设 50–5000 或无限。无限表示按需保留已加载页，禁止初始全量预取。 |
| 达到上限 | 保留最新内容，停止自动加载并明确提示可在显示设置中提高上限。区分已达上限和服务器已无更早内容。若一页中途被截断，不得继续用页末游标跳过未展示数据。调整上限后允许重建分页起点再向上加载。 |

页大小是实现默认值。若真实协议或现有代码要求调整，记录理由并更新对应测试，保持每次加载有明确上界。不开启 deferImages、deferOutput 或其他需要额外回填的选项。

## 实施顺序与逐项验收

### A　协议样本与失败用例

- 记录 Git、CLI、依赖和基线检查情况。执行 `codex app-server generate-ts --experimental --out <临时目录>`，重点核对 ThreadResumeResponse、ThreadForkParams、ThreadTurnsListResponse、ThreadItemsListResponse、ThreadListEntry 和 TurnItemsView。若安装版本不同，标明目标版与实际运行版，不改全局安装。
- 用临时 HOME、CODEX_HOME、工作区和本地固定模型响应，建立可重复运行的两类合成会话。以 stdio 启动真实 app-server，使用项目一致的 experimentalApi 能力。用小页验证游标、先后顺序、单轮跨页、旧格式降级、恢复和分叉。每个进程有超时并清理。使用虚构文本与唯一 ID，不使用真实账号、历史、密钥或付费模型。
- **通过条件**　有可重复运行的最小测试样本或生成器，能断言实际请求和预期时间顺序。迁移前的测试至少能暴露旧的全量请求或空 turns 无法还原正文的问题。无需提交整套协议或数据库。

### B　共享 Rust 层、IPC 与 daemon

- 在 `src-tauri/src/shared/codex_core.rs` 处理恢复与分叉参数，新增两个有界列表请求。沿 `src-tauri/src/codex/mod.rs`、`src-tauri/src/lib.rs`、`src/services/tauri.ts`、`src-tauri/src/bin/codex_monitor_daemon.rs` 和 `src-tauri/src/bin/codex_monitor_daemon/rpc/codex.rs` 接通。建议命令名为 `list_thread_turns` 和 `list_thread_items`。复用既有连接、工作区路由和错误结构。
- 保留原有 resume、fork 命令名和外层结构。核查所有读取 turns 的调用方。区分传输异常和返回值内的 RPC error，保留错误码。前端只通过 tauri 服务层调用。A 至 D 联调完成前避免交付会显示空白历史的中间版本。
- **通过条件**　Rust 和前端契约测试断言请求方法、参数、响应映射、首个及后续游标、错误码。应用与 daemon 对同一输入行为一致，正常分页路径没有全量历史请求。

### C　分页状态、转换与并发合并

- 在 `src/features/threads/hooks/` 中分离加载控制与纯数据合并。参考 `useThreads.ts`、`useThreadsReducer.ts`、`threadReducer/threadItemsSlice.ts`、`threadReducer/threadConfigSlice.ts`、`src/utils/threadItems.conversion.ts`、`threadItems.listOps.ts` 和 `threadItems.explore.ts`。保持现有 reducer 职责，不在组件另存一份完整消息。
- 每个工作区与线程组合维护加载代次、模式、游标、加载中、可重试错误和结束状态。单页请求去重。切换、刷新、归档、断开和重新连接后，旧响应不能改变新代次或当前视图。失败保留已有内容与游标。空页、有游标但无可渲染条目、重复或循环游标必须有终止条件，不能自旋。
- 新格式逐页将倒序条目恢复为时间正序。旧格式只反转轮次顺序，保留每轮内部 item 顺序。按稳定身份去重，保留 turnId 与 itemId 的对应关系，不能按文本去重。旧页前插必须基于提交时的最新状态，实时增量、已完成消息和本地待确认项不能被迟到的历史覆盖。复用正常转换与截断规则，勿把摘要当作完成正文。
- **通过条件**　用至少三页数据证明完整顺序、边界重叠、相同文本不同 ID、单轮跨页、重复触发、迟到响应、断线重试、流式更新和达到上限的行为。失败时不得误标为已加载或已到第一页。

### D　恢复、刷新与分叉接入

- 修改 `useThreadActions.ts` 的 resume、refresh、fork 以及 `src/features/threads/utils/threadActionHelpers.ts` 的 buildResumeHydrationPlan。检查 loadedThreadsRef、replaceOnResumeRef、已有本地消息时的提前返回和强制刷新。元数据成功与首屏可用是不同状态。新建且尚无持久化历史的线程仍能发送首条消息。
- 最近轮次负责恢复处理中状态和 activeTurnId。早期页不能改写最新预览、标题、未读、审查状态或当前轮次。保留协作父子关系、隐藏线程规则和现有审批队列。刷新开启新代次，首屏成功前保持旧画面，成功后使用新游标，避免拼接过期快照。不能在每次展开历史时重新 resume。
- **通过条件**　覆盖打开、刷新、刷新失败重试、切换 A → B → A、活跃轮次恢复与中断、分叉及子线程重试、空会话。强制刷新和旧页返回均不能吞掉期间到达的新消息。保持阶段 1 的独立审查与权限流程可用。

### E　聊天界面与滚动体验

- 沿 `useThreads.ts`、`MainApp.tsx`、`useMainAppLayoutSurfaces.ts` 的 messagesProps 接入 `Messages.tsx` 和 `useMessagesViewState.ts`。首屏定位最新消息。用户上滑接近顶部时加载一页，提供可点击、可键盘操作的加载与失败重试入口。内容不足一屏也能主动加载。避免列表渲染后接连拉完所有页。
- 前插前记录首个可见稳定条目及相对位置，布局更新后恢复，处理工具分组或锚点消失的情况。历史加载与原有自动滚底分开。阅读旧消息时新消息不能拉回底部，在底部时保留跟随。区分加载中、首屏失败、分页失败、已到最早及达到本地上限。复用现有设计系统和界面语言。按需修正 `SettingsDisplaySection.tsx` 帮助文字。
- **通过条件**　组件测试覆盖顶部触发、滚动锚点、重试、底部跟随和上限提示。使用能实际计算布局的浏览器或 Tauri 验证至少一次前插及并发追加。若仅能模拟布局，明确标注视觉验收未完成。

### F　回归与交付

| 场景 | 可核查的验收结果 |
|---|---|
| 冷启动长会话 | 正常新格式一次恢复，最多一次近期轮次查询和一次正文查询。请求数不随历史总长度增长，无逐轮请求、后台全量循环或全量历史弃用通知。 |
| 跨页与边界 | 合成至少 250 条可显示消息及一轮超过单页的数据。默认上限下保留最新 200 条并提示上限。无限模式下逐页读到开头，最终 ID 序列和内容与固定样本一致。 |
| 旧格式 | 旧会话能读到较早轮次和工具条目。明确 legacy 时不反复试错。新格式方法不受支持时至多切换一次，切换前后不得混用游标。 |
| 故障与并发 | 分页失败后同游标可重试。刷新、重连、实时追加、跨线程切换、重复游标均无丢失、倒序、串线程或无限请求。 |
| 双端 | 同一组契约覆盖应用与 daemon 请求路由，至少一条真实 CLI 多页读取路径，分别报告代码路径测试、CLI 探针和界面实测。 |

先跑对应模块测试，再执行 `npm run typecheck`、`npm run test`，在 `src-tauri` 下执行 `cargo check --locked`、`cargo test --locked --lib`、`cargo test --locked --bin codex_monitor_daemon`。回仓库根目录运行 `git diff --check` 与 `git status --short`，检查新增文件。同步 `docs/app-server-events.md` 中支持与缺失清单、相关 README 和帮助文案，只描述实际支持的行为。

**停止条件**　A 至 F 均有证据，矩阵通过且无新增回归后结束。遇到阻塞先排查并尝试安全替代方案，继续其他独立项。无法完成时报告具体命令、影响和剩余验收，不将模拟结果写成实测。交付报告列出改动、测试数字、请求次数、双端覆盖、未验证场景和风险。不提交或推送 Git，不启动下一阶段。
