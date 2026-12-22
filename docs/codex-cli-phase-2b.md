# 阶段 2B 开发与验收计划 · 多代理和配置管理

**交付目标**　用户修改应用外观、快捷键或输入偏好时，Codex 的配置文件保持原样。用户主动编辑 Codex 设置时，只修改目标主机上选中的字段。Agents 和 Features 页面分别说明已保存的配置、CLI 报告的运行状态和模型声明的能力，避免误判多代理是否可用。

**基线**　保留工作树中的阶段 1 和 2A 实现，包括尚未提交的新文件。以 [Codex CLI 0.179.0](https://github.com/openai/codex/releases/tag/rust-v0.179.0) 为可重复验收版本。对照 [配置参考](https://learn.chatgpt.com/docs/config-file/config-reference)、[App Server 协议](https://learn.chatgpt.com/docs/app-server) 和目标版本实际行为。在线文档、项目运行手册与目标版本不一致时，以目标版本的源码、生成类型和隔离探针确定行为。

**边界**　仅覆盖现有全局配置、现有角色编辑、相关应用偏好与模型能力展示。保留用户手动编辑原始 TOML 的入口。不新增项目级配置编辑器、角色自动发现系统、全量设置管理器、热重载服务或新代理执行引擎。阶段 2A 历史分页、2C 新消息及事件、阶段 3 CI、依赖升级和发版均不在本轮范围内。

## 必须执行的配置规则

| 对象 | 读写和展示规则 |
|---|---|
| 应用偏好 | `update_app_settings` 只保存 CodexMonitor 偏好。启动、读取、旧设置迁移、切换工作区和普通保存均不得创建或重写 Codex 的 `config.toml`。不通过比较两份完整设置对象推断用户要改哪个 CLI 字段。 |
| Steer 与协作模式 | `features.steer`、`features.collaboration_modes` 在目标 CLI 为 removed。停止将其作为能力开关和写入目标。保留应用内 Queue/Steer 默认行为、单次反向发送、Active Turn 约束、Plan/Default 切换及快捷键。旧应用字段可兼容读取，不能让失效的 TOML 标志禁用有效请求。 |
| Personality | 区分已移除的 `features.personality` 和顶层 `personality`。模型不支持时不显示可生效的风格选择器，不写入默认 friendly，不清理已有用户值。 |
| Apps 与 Unified Exec | `features.apps` 和 `features.unified_exec` 只经专用操作写入。已连接时使用 `experimentalFeature/list` 的阶段、enabled 与 defaultEnabled。区分未配置、显式 false、运行中值和加载失败。未连接时不能把旧应用默认值写回配置。 |
| 多代理 | 使用 `agents.enabled` 表示全局配置意图，缺省为继承，目标版本默认开启。已弃用的 `features.multi_agent` 仅影响 V1 回退，保留并提示。独立展示 `features.multi_agent_v2`。当它开启时提示其对禁用行为的影响，不自动修改第二个开关，也不宣称子代理已完全关闭。 |
| 并发与深度 | 优先读取 `agents.max_concurrent_threads_per_session`，兼容旧别名 `agents.max_threads`。用户明确修改并发时一次写入规范键并移除旧别名。若两个键已共存，阻止结构化写入并提示冲突，不猜测保留哪个值。未配置显示继承。保留 `max_depth` 的独立编辑，仅对实际修改的字段校验。 |
| 模型能力 | 从 `model/list` 保留 `multiAgentVersion` 的 disabled、v1、v2、null 或未知值及 `supportsPersonality`。能力与实际工具可用性分开展示。能力未知或模型目录不可用时允许继承，不强行选定模型。 |

## 实施顺序

### A　冻结基线和故障样本

- 先读 `AGENTS.md`、`docs/multi-agent-sync-runbook.md`、`docs/app-server-events.md`、`docs/codebase-map.md` 和项目协议同步技能。记录 HEAD、分支、已跟踪差异及未跟踪文件。对计划涉及的脏文件保存临时基线或哈希，交付时区分本轮净改动。禁止 reset、stash、覆盖已有工作或擅自提交。
- 在临时 HOME、CODEX_HOME 和工作目录中运行 `codex --version`、`codex features list`、`codex app-server generate-ts --experimental --out <临时目录>`。用真实 stdio app-server 查询 `experimentalFeature/list`、`model/list`、`config/read`。仅记录必要字段，兼顾分页、空值和警告。用 `codex app-server --strict-config --print-startup-config` 对照检查 TOML。单一命令退出成功不能证明配置生效。
- 若本机版本不同，明确区分版本，不替换全局 CLI。没有同级 Codex 源码时使用对应发布标签及安装版本探针。不要读取用户真实配置、令牌和会话，不运行付费推理；测试进程设置超时并回收。
- **验收**　建立可重跑的最小配置样本。先用测试暴露普通保存污染 TOML、旧并发别名冲突、超出旧 UI 限制的值被回退覆盖这三类故障。

### B　分离应用保存与 Codex 配置写入

- 检查 `src-tauri/src/shared/settings_core.rs`、`src-tauri/src/codex/config.rs`、`src-tauri/src/shared/config_toml_core.rs`、`src-tauri/src/settings/mod.rs`、`src-tauri/src/storage.rs`、`src/features/settings/hooks/useAppSettings.ts` 和 `useSettingsFeaturesSection.ts`。移除普通保存中批量写 Codex 的副作用。保留旧 AppSettings 反序列化及已有发送偏好。同步接通显式功能编辑，不能让 Apps 与 Unified Exec 失去写入入口。
- 复用现有文件策略和 TOML 编辑器。每次明确编辑重新读取最新文档，串行化同一进程内相关的读取、修改和落盘操作。保留无关字段、注释、角色、项目、配置档和未知表。无变化不写文件。无效 TOML、结构不支持或写入失败要返回可理解的错误并保留原文件，不以空文档重建，不吞掉错误。避免在错误或调试日志中暴露完整配置和密钥。
- **验收**　应用启动、读取、修改主题或追问偏好及保存后，原文件逐字节不变，缺失文件保持缺失。打开设置后从外部改动不相关键，再操作单个开关，外部改动仍存在。模拟两个不同字段紧邻写入、失败后重试以及有注释的 TOML。

### C　迁移 Agents 核心字段

- 检查 `src-tauri/src/shared/agents_config_core.rs`、`src/services/tauri.ts`、`useSettingsAgentsSection.ts` 和 `SettingsAgentsSection.tsx`。将每次提交三个值的流程改为表达单字段意图的补丁，明确区分不修改、设值、恢复继承。优先新增向后兼容的字段或独立补丁命令，保留旧调用方的解析和现有 RPC 方法名。客户端、应用、daemon 必须一致。
- 并发数遵循目标版正整数约束。旧界面的并发 12、深度 4 是应用限制，不能用它们把用户已有的 16、5 悄悄换成 6、1。用目标版本校验可编辑范围，无法确认的值保留原样并说明。未设值不能冒充 CLI 的运行上限。只修改 enabled 或深度时不要迁移、删除或补写其他字段。
- 将目标版已确认的 `[agents]` 配置键列为保留名，防止当作角色、创建同名角色或覆盖配置。包括 enabled、两个并发键、max_depth、default_subagent_model、default_subagent_reasoning_effort、job_max_runtime_seconds 和 interrupt_message。
- **验收**　覆盖空表、仅旧键、仅新键、两键共存、V1 旧开关、V2 与 enabled 冲突、显式 false、恢复继承、非法数值和旧界面上限之外的合法值。按 B 的文件规则验证每次写入。合法样本重新加载后通过目标 CLI 严格校验。

### D　功能与模型能力接入界面

- 检查 `src/features/models/utils/modelListResponse.ts`、`src/types.ts`、`useSettingsDefaultModels.ts`、`SettingsFeaturesSection.tsx`、`SettingsComposerSection.tsx` 及 Agents 页面。复用现有功能分页和模型目录。区分服务端状态、持久化意图和缺省值。已弃用或已移除的键不能通过通用写入接口重新写入。避免 Agents 和 Features 出现两个互相矛盾的 V2 控件。
- 让输入框、快捷键与设置使用一致的能力来源。保留用户明确选择的 Queue/Steer 偏好。检查 `MainApp.tsx`、`useMainAppComposerWorkspaceState.ts`、`useQueuedSend.ts` 和 `useThreadMessaging.ts`，仅做必要接线。保存成功后重新读取持久化值，运行状态未变时提示需重连或重启，不重启活跃会话。写入失败恢复界面并允许重试。丢弃工作区或后端切换后的迟到响应。
- **验收**　测试无连接、加载失败、功能列表多页、过期键、模型版本未知、V2 覆盖提示、重连前后状态与切换工作区。验证过期标志为 false 时仍可使用有效的 Steer 和协作模式，用户的 Queue 偏好不变。

### E　角色模板和本地、远程一致性

- 取消 UI 与 Rust 创建模板时无条件写死的 `gpt-5-codex` 和默认推理强度。默认继承时省略对应字段。显式选择才写入，保留现有自定义模型及角色文件。回归创建、更新、重命名、删除和外部 config_file 的现有保护，测试只在临时目录进行。无需改写全部角色或实现新角色来源。
- 应用偏好留在客户端。Codex 功能和代理配置作用于用户所选后端。复用 `set_codex_feature_flag`、`get_agents_settings` 等能力，核对 `src-tauri/src/codex/mod.rs`、`src-tauri/src/lib.rs`、`src-tauri/src/bin/codex_monitor_daemon.rs`、`src-tauri/src/bin/codex_monitor_daemon/rpc/codex.rs`、`rpc/workspace.rs`、`src-tauri/src/remote_backend/mod.rs` 和前端 IPC。远程失败不得回写本机。配置文件定位操作不能将远程路径当成本地路径打开。
- **验收**　用两个独立临时根目录覆盖本机与远程选择、写入目标、断开失败和切换后的旧响应。应用与 daemon 对同一输入生成等价配置。契约模拟和真实跨进程测试分别报告。

### F　整体验收与停止条件

| 核心样本 | 通过条件 |
|---|---|
| 无配置、普通保存 | 不创建全局配置；已有配置逐字节不变 |
| 旧配置、单键修改 | 旧字段不因启动自动迁移；只有编辑并发才迁移别名，严格校验通过 |
| 新并发 16、深度 5、自定义角色 | 只切换 enabled 后其他字段、角色及注释保持原样 |
| 重复别名、非法 TOML、写入失败 | 拒绝写入，用户看到错误，原文件不变 |
| 过期功能、运行状态、模型能力 | 过期键不写回，已保存与运行中状态可区分，无虚假的能力结论 |
| 远程模式 | 仅目标端配置发生预期变化，网络错误无本机副作用 |
| 应用回归 | Queue/Steer、协作模式、Apps、角色管理、阶段 1 交互与阶段 2A 历史测试通过 |

各项先运行定向测试，最后执行 `npm run typecheck`、`npm run test`，在 `src-tauri` 下执行 `cargo check --locked`、`cargo test --locked --lib`、`cargo test --locked --bin codex_monitor_daemon`。运行隔离 CLI 配置探针，核对项目实际生成的文件。回仓库根目录执行 `git diff --check`、`git status --short`，检查未跟踪文件并与起点对照。更新 README、`docs/multi-agent-sync-runbook.md` 及受影响的协议说明，只描述最终行为。

**完成定义**　A 至 F 各有证据，矩阵全部通过，无新增回归即停止。不得为完成验收清理用户配置、放宽安全约束、删除有效断言、提交或推送 Git。遇到真实阻塞先尝试安全替代路径并继续独立项。最终逐项列出文件、测试结果、CLI 实测、模拟覆盖、未验证项和本轮净改动，不能把解析成功等同于模型实际执行。不要启动阶段 2C。
