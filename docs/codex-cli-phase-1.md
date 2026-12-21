# CodexMonitor 阶段 1 开发与验收计划

目标是让本地应用和远程 daemon 在 Codex CLI 0.179.0 上完成下列六项交互。按 A 至 F 顺序交付，每项都要有能捕获原故障的自动化测试、实现和验收证据。六项完成后执行整体验收，停止扩展范围。

## 基线与边界

- 起点为 CodexMonitor 0.7.68（`dd61b9a`）。以工作区现状为准，保留用户改动。先读 `AGENTS.md`、`docs/app-server-events.md` 和 `.codex/skills/app-server-events-sync/SKILL.md`。已有支持清单只用于定位，须核对实际收发内容。
- 记录 `git status --short --branch`、`git rev-parse --short HEAD`、`codex --version`。用 `codex app-server generate-ts --experimental --out <临时目录>` 导出协议。参考 [0.179.0 发布版](https://github.com/openai/codex/releases/tag/rust-v0.179.0) 和 [App Server 文档](https://learn.chatgpt.com/docs/app-server)。若本机版本不同，区分目标版契约与本机实测结果，不改全局 CLI，不自动扩大支持范围。
- 临时 HOME、CODEX_HOME、工作区和测试数据相互隔离。真实 CLI 探针使用 stdio、项目同款 initialize 能力和本地固定响应服务。禁止使用真实账号、用户会话、真实密钥或付费模型。所有探针有超时并清理子进程。无须依赖上次会话的临时文件。
- 保持现有 IPC 和 daemon RPC 外层契约。共享 Rust 逻辑放在 `src-tauri/src/shared/`。优先复用 `respond_to_server_request` 的 `workspaceId/requestId/result`。核对 `src-tauri/src/codex/mod.rs`、`src-tauri/src/bin/codex_monitor_daemon/rpc/codex.rs` 与 `src/services/tauri.ts`。事件通过 `src/services/events.ts` 分发，复用设计系统和项目导入别名。
- 本阶段不做历史分页、多代理配置迁移、全量事件补齐、CI 定时任务、依赖大升级或发布。仅添加六项所需的事件、类型、组件、测试和文档。

## A　权限审批与请求清理

入口为 `src/utils/appServerEvents.ts`、`src/features/app/hooks/useAppServerEvents.ts`、`ApprovalToasts.tsx`、`useThreadApprovalEvents.ts`、`useThreadApprovals.ts`、`threadReducer/threadQueueSlice.ts` 和 `src/services/tauri.ts`。

- 按方法区分命令、文件和 `item/permissions/requestApproval`。前两种保留现有 decision 及命令记忆规则。权限请求独立展示网络、文件路径和读写范围，必须明确同意，不走命令前缀自动批准或全局回车快捷键。
- 仅返回确认过且属于原请求的授权，默认限定本轮。拒绝返回 `{"permissions":{},"scope":"turn"}`。按生成类型处理 fileSystem.entries、兼容 read/write 和空值。未知范围不得扩大授权。
- 接入 `serverRequest/resolved`，让审批、用户输入、MCP 共用可靠的去重与清理规则。保留数字或字符串 ID 的原类型，按工作区和请求 ID 匹配并核对线程。处理重复事件、外部完成、发送中重复点击、发送失败重试和工作区断开。清理后恢复应继续的排队消息。
- **验收** 覆盖 ID 0、字符串 ID、不同工作区同 ID、先收到 resolved 再完成本地提交、拒绝及命令审批回归。真实 CLI 启用测试用 request_permissions_tool，向临时目录请求权限。检查工具最终收到的允许集合和拒绝空集合，仅看发送成功或弹窗消失不算通过。

## B　敏感输入

入口为 `src/types.ts`、`useAppServerEvents.ts`、`RequestUserInputMessage.tsx`、`useThreadUserInput.ts` 和 `MessageRows.tsx`。

- 保留每个问题的 `isSecret`，沿用现有兼容命名策略。敏感字段使用遮蔽控件。原文仅用于临时输入和必要的协议提交，不加入会话条目、持久化数据、调试日志、错误提示、通知或分析事件。检查通用 IPC 日志。提交、关闭、外部解决和切换请求时清除残留。
- **验收** 用虚构哨兵字符串测试普通与敏感问题混合、切换、失败重试及重复提交。断言发出的答案正确，聊天记录和日志无哨兵值，普通回答依旧可见。测试使用模拟数据，不声称已验证真实服务端的触发频率。

## C　账号读取

入口为 `src-tauri/src/shared/codex_core.rs` 的 `account_read_core` 和 `src-tauri/src/shared/account.rs`。

- `account/read` 发送空对象。区分成功、有权威未登录结果、RPC 错误和无连接，避免旧文件把已退出的账号重新显示为在线。保留有效的离线回退与 API Key 场景，不改变其他无参方法。
- **验收** Rust 测试断言实际请求参数、ChatGPT、API Key、未登录、无会话和错误回退。空白 CODEX_HOME 下真实 CLI 对照 null 与空对象，后者应得到合法 result，无须登录。

## D　跨工作区 Skills

入口为 `src-tauri/src/shared/codex_core.rs`、`src/features/skills/hooks/useSkills.ts` 和 `src/utils/appServerEvents.ts`。

- 用 `cwds: [workspacePath]` 查询，不再依赖 cwd 或 skillsPaths。按返回的 cwd 选择对应列表，处理路径规范化、空结果和错误。接入 `skills/changed`，保留现有旧事件支持。共享进程收到无工作区归属的失效通知时也要刷新正确的活动工作区。防止慢响应覆盖新工作区或丢掉刷新。
- **验收** 同一 app-server 从 A 启动，A、B 各放一个唯一测试技能。验证 A → B → A、请求逆序、空列表和变更刷新。要核对返回目录和项目技能名，允许共用全局技能。若测试需要项目信任，仅写入临时配置。

## E　独立审查

入口为 `useThreadMessaging.ts`、`useThreadActions.ts`、`useThreads.ts`、`useDetachedReviewTracking.ts` 和 `src-tauri/src/shared/codex_core.rs`。

- 保留 Inline 和 Detached 设置。Inline 在当前线程启动。Detached 优先复用 `startThreadForWorkspace(workspaceId, { activate: false })` 创建独立线程，再向该线程发送 inline 审查。保留审查目标和工作区，禁止向 CLI 发送 detached。保留父子链接、命名、开始与结束通知及父线程焦点。
- **验收** 断言两种模式的实际请求顺序、线程 ID 和 delivery。覆盖建线程失败、审查失败和快速结束。失败时不误报成功，不锁住父线程，不自动在父线程重复审查，不删除用户数据。真实 CLI 配本地模拟模型验证审查启动和结束。

## F　MCP 交互

入口为 `mcpServer/elicitation/request`、事件路由、线程请求队列和现有输入 UI。核对导出的 McpServerElicitationRequestParams、McpServerElicitationRequestResponse 和 ServerRequestResolvedNotification。

- 支持标准 form 的字符串、数值、整数、布尔值、单选枚举和必填校验，保留值类型。支持 url 模式，显示来源和目标地址，由用户明确选择是否打开及确认，禁止自动打开或自动同意。使用已有安全的外链入口，拒绝危险协议。
- 区分 accept、decline、cancel，按协议构造 content 和 _meta。turnId 可为空。遇到扩展验证模式、复杂表单或不能正确校验的约束时，说明原因并提供明确的拒绝或取消路径，不提交残缺内容，不让请求静默挂起。本阶段不实现专有身份验证或通用 JSON Schema 渲染器。
- **验收** 用可重复的模拟服务端请求验证表单成功、非法值、URL 确认、拒绝、取消、未知模式、重复提交、外部解决及跨线程切换。确认响应 ID、内容、队列和输入状态。不得访问真实外部认证地址。

## 整体验收与停止条件

1. 每项先跑对应的定向测试，再检查实际传输的 JSON 和界面结果。手写协议探针只证明 CLI 行为，必须另有测试经过项目真实的请求构造、解析或响应路径。覆盖应用和 daemon 共享契约。
2. 执行 `npm run typecheck`、`npm run test`、`cd src-tauri && cargo check`，在 Rust 目录运行受影响模块的 `cargo test`。回仓库根目录执行 `git diff --check`、`git status --short` 并检查新增文件。若有失败，区分已有问题与本次回归。
3. 同步 `docs/app-server-events.md` 中涉及的路由、支持范围和限制，按需更新 README。文档只保留当前行为。保留可复用的测试，不提交生成的整套协议、临时账号、日志或模型数据。
4. 以 A 至 F 列出实现、测试、实测或模拟证据及剩余风险。被环境阻塞时尝试安全替代方案，继续独立项。未验证项明确标注，不能用模拟结果代替实测结论。上下文压缩后依据工作树和验收清单继续，避免重复实施。
5. 六项通过且无新增回归即结束。若存在无法排除的硬阻塞，完成可独立交付的部分，列出具体失败命令、原因及剩余验收项。不要进入阶段 2 或 3。
