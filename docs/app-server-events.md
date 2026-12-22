# App-Server Events Reference (Codex 0.179.0, `def35dcf1e9d26e96d542cbe87d9db15d088cb6b`)

The protocol baseline is [Codex CLI 0.179.0](https://github.com/openai/codex/releases/tag/rust-v0.179.0).
The inventories include experimental and legacy methods exported by this CLI.
A routed method indicates that the client handles the event or request. Individual
schema extensions may have narrower support, as described below.

Use `.codex/skills/app-server-events-sync/SKILL.md` and the comparison workflow
below when changing the protocol baseline.

## Where To Look In CodexMonitor

Primary app-server event source of truth (methods + typed parsing helpers):
- `src/utils/appServerEvents.ts`

Primary event router:
- `src/features/app/hooks/useAppServerEvents.ts`

Event handler composition:
- `src/features/threads/hooks/useThreadEventHandlers.ts`

Thread/turn/item handlers:
- `src/features/threads/hooks/useThreadTurnEvents.ts`
- `src/features/threads/hooks/useThreadItemEvents.ts`
- `src/features/threads/hooks/useThreadApprovalEvents.ts`
- `src/features/threads/hooks/useThreadUserInputEvents.ts`
- `src/features/threads/hooks/serverRequests.ts`
- `src/utils/permissionApproval.ts` and `src/utils/mcpElicitation.ts`
- `src/features/app/components/ApprovalToasts.tsx`, `RequestUserInputMessage.tsx` and `McpElicitationForm.tsx`
- `src/features/skills/hooks/useSkills.ts`

State updates:
- `src/features/threads/hooks/useThreadsReducer.ts`

Item normalization / display shaping:
- `src/utils/threadItems.ts`

UI rendering of items:
- `src/features/messages/components/Messages.tsx`

Primary outgoing request layer:
- `src/services/tauri.ts`
- `src-tauri/src/shared/codex_core.rs`
- `src-tauri/src/codex/mod.rs`
- `src-tauri/src/bin/codex_monitor_daemon.rs`

## Supported Notifications

- `account/login/completed`
- `account/rateLimits/updated`
- `account/updated`
- `app/list/updated`
- `configWarning`
- `deprecationNotice`
- `error`
- `hook/completed`
- `hook/started`
- `item/agentMessage/delta`
- `item/commandExecution/outputDelta`
- `item/commandExecution/terminalInteraction`
- `item/completed`
- `item/fileChange/outputDelta`
- `item/fileChange/patchUpdated`
- `item/mcpToolCall/progress`
- `item/plan/delta`
- `item/reasoning/summaryPartAdded`
- `item/reasoning/summaryTextDelta`
- `item/reasoning/textDelta`
- `item/started`
- `model/rerouted`
- `serverRequest/resolved`
- `skills/changed`
- `thread/archived`
- `thread/closed`
- `thread/deleted`
- `thread/name/updated`
- `thread/reverted`
- `thread/settings/updated`
- `thread/started`
- `thread/status/changed`
- `thread/tokenUsage/updated`
- `thread/unarchived`
- `turn/completed`
- `turn/diff/updated`
- `turn/plan/updated`
- `turn/started`
- `warning`

## Additional Stream Methods

- `codex/backgroundThread` hides internal background threads.
- `codex/connected` identifies a connected workspace.
- `codex/disconnected` clears pending requests on process exit. A lost remote connection clears requests across the connection.
- `codex/event/skills_update_available` is the legacy workspace-scoped skill refresh signal.

## Thread items and live updates

The 0.179.0 export contains 90 server notifications (39 handled), 199 client
requests (25 used) and 10 server requests (5 handled). The four additional
stream methods above are outside those unions.

`item/started` and `item/completed` carry `threadId`, `turnId` and `item`.
`threadItems.conversion.ts` calls the same activity converter for live events,
`thread/items/list` entries and full legacy turns. Tool rows keep their turn
and item IDs within the workspace and thread. The message view uses plain
text for summaries and keeps these rows out of user message handling.

| ThreadItem | Display and limits |
| --- | --- |
| `subAgentActivity` | `kind` identifies started, interacted, interrupted or completed activity. The row uses `agentPath` or `agentThreadId`. Only agents in the visible workspace list have links. Activity creates no parent links or hydration requests. The separate collaboration tool remains supported. |
| `dynamicToolCall` | `namespace`, `tool`, `status` and `success` identify the call and outcome. From `contentItems` the row shows up to 240 characters of the first text part and counts images and audio. Arguments and media URLs are omitted. `item/tool/call` execution is unsupported. |
| `imageGeneration` | `status`, usage-limit failure or a generic failure, and a host-save hint for `savedPath`. A `result` can preview inline PNG data with at most 2 MiB of encoded input and dimensions up to 4096 × 4096. Invalid, unsupported or oversized images and `fileId` references show placeholders. No paths are opened or URLs fetched. |
| `hookPrompt` | Only the number of `fragments` is shown. No prompt text, resend, title generation or user input. |
| `sleep` | A nonnegative safe integer `durationMs` is shown in milliseconds. Otherwise the row says “Waiting”. No timer or turn transition. |
| `functionCallOutput` | `name` and optional `namespace` with a text label or a part count for `output`. Counts file references and encrypted parts without exposing output, files, media or ciphertext. |

### Notification ownership

`appServerEvents.ts` validates notifications before `useAppServerEvents.ts`
dispatches them. The following methods take no request ID and send no reply.
The desktop and TCP daemon use the same app-server workspace mapping and
`app-server-event` payload. Hidden background events are suppressed. Debug
history omits item, turn and thread event bodies and raw warning details.

| Notification | Consumer and behavior |
| --- | --- |
| `item/mcpToolCall/progress` | `threadItemsSlice.ts` matches workspace, `threadId`, `turnId` and `itemId`. A running MCP row shows only the latest `message` up to 500 characters. Terminal rows ignore progress. |
| `item/fileChange/patchUpdated` | The same identity targets a running file change. Each `changes` snapshot replaces paths, kinds and diffs, including empty lists. File output deltas and the turn diff are separate. The final item takes precedence. |
| `warning` | A `threadId` targets that thread's notices. A null or absent target shows the concise `message` as a global toast. |
| `configWarning` | A connection-level toast shows only `summary`. The config path, range and details are omitted. |
| `deprecationNotice` | A connection-level toast shows only `summary`. Shared deliveries use a 64-entry, ten-second duplicate filter. |
| `model/rerouted` | A thread notice identifies `turnId`, `fromModel`, `toModel` and the reason. An unknown reason uses a generic explanation. The next model selection stays unchanged. |
| `thread/settings/updated` | Experimental in the tagged source. Only `threadSettings.model` and `effort` appear in the session view. Missing effort is unknown and null means default. Updates never write composer preferences, permissions or TOML. |
| `thread/reverted` | `useThreads.ts` invalidates the target `threadId`, its cursors and requests. The visible thread reloads the latest page and keeps live changes during the read. Inactive threads refresh when opened. Initial failures use the history retry control. |
| `thread/deleted` | The target `threadId` loses its summary, pin, history, preview and runtime state. The active selection clears. Visible children remain. The connection and client reject late events, and list and page responses cannot reinsert the deleted thread. |

Thread notices keep the last eight distinct messages per workspace and
thread. Disconnect clears the corresponding runtime snapshots. Both external
history changes clear matching approval and input requests and isolate older
queue generations. Unsent queued text and deleted drafts are available for
manual copying in that workspace's composer until dismissed or the window
closes. Neither change issues an archive, revert, delete or automatic reply.

## Interaction and request lifecycle

`src/features/threads/hooks/serverRequests.ts` tracks live requests by workspace
and typed ID. An ID of `0` is distinct from `"0"`. A matching
`serverRequest/resolved` also requires the same thread. It clears the UI even
when another client supplied the response. A local send can be retried on
failure. An in-flight duplicate or late completion cannot submit again or
remove a replacement request. Thread closure, matching turn completion and
workspace disconnect clear stale prompts. Standalone MCP requests can have a
null turn ID. The composer uses the live input queue for its existing pause
setting.

Both Tauri and the daemon forward `respond_to_server_request` with
`workspaceId`, `requestId` and `result`. The shared Rust layer writes
`{ id, result }` to app-server.

- Command and file approvals use `{ decision }`. Only command approvals use remembered command prefixes.
- Permission approval displays the requested network and file access. Explicit consent grants the displayed profile for one turn. File entries take precedence over legacy read/write arrays. The client preserves deny rules and offers only decline for unsupported profiles. Decline sends `{"permissions":{},"scope":"turn"}`. The global Enter shortcut cannot grant permissions.
- User input uses `{ answers }`. Questions marked `isSecret` or `is_secret` have masked inputs. Their answers are cleared on submit and excluded from conversation entries and debug output. Retrying requires re-entering secret answers.
- MCP form and URL requests use the same thread input queue. Replies contain `action`, `content` and `_meta`. Form acceptance returns a typed object. URL acceptance, decline and cancel send null content. Client metadata is null. Only an explicit click opens an HTTP(S) URL. Confirmation is a separate action.
- MCP forms support strings, numbers, integers, booleans, single-select string enums, required fields, length bounds and numeric ranges. Unsupported constraints, nested schemas, arrays and proprietary verification modes show an explanation with decline and cancel actions. The client does not send partial forms.

## Conversation Compaction Signals (Codex v2)

Codex currently exposes two compaction signals:

- Preferred: `item/started` + `item/completed` with `item.type = "contextCompaction"` (`ThreadItem::ContextCompaction`).
- Deprecated: `thread/compacted` (`ContextCompactedNotification`).

CodexMonitor status:

- It routes `item/started` and `item/completed`, so the preferred signal reaches the frontend event layer.
- It renders/stores `contextCompaction` items via the normal item lifecycle.
- It ignores deprecated `thread/compacted`.

## Missing Events

| Group | Methods |
| --- | --- |
| Other | `guardianWarning` |
| account | `account/gatewayOAuth/changed` |
| autoApprovalReview | `autoApprovalReview/strictReviewRequired` |
| command | `command/exec/outputDelta` |
| externalAgentConfig | `externalAgentConfig/import/completed`, `externalAgentConfig/import/progress` |
| fs | `fs/changed` |
| fuzzyFileSearch | `fuzzyFileSearch/sessionCompleted`, `fuzzyFileSearch/sessionUpdated` |
| item | `item/autoApprovalReview/completed`, `item/autoApprovalReview/started` |
| mcpServer | `mcpServer/event/stream/notification`, `mcpServer/oauthLogin/completed`, `mcpServer/startupStatus/updated` |
| model | `model/safetyBuffering/updated`, `model/verification` |
| modelProvider | `modelProvider/authRecoveryCompleted`, `modelProvider/authRecoveryStarted` |
| process | `process/exited`, `process/outputDelta` |
| project | `project/changed` |
| rawResponse | `rawResponse/completed` |
| rawResponseItem | `rawResponseItem/completed` |
| remoteControl | `remoteControl/status/changed` |
| thread | `thread/attachment/updated`, `thread/compacted`, `thread/environment/connected`, `thread/environment/disconnected`, `thread/goal/cleared`, `thread/goal/updated`, `thread/prediction/updated`, `thread/project/updated`, `thread/queue/changed`, `thread/readState/changed`, `thread/realtime/closed`, `thread/realtime/error`, `thread/realtime/item/completed`, `thread/realtime/item/started`, `thread/realtime/item/transcript/delta`, `thread/realtime/itemAdded`, `thread/realtime/outputAudio/delta`, `thread/realtime/sdp`, `thread/realtime/started`, `thread/realtime/transcript/delta`, `thread/realtime/transcript/done`, `thread/sample/textDelta`, `thread/search/partial`, `thread/section/changed` |
| turn | `turn/moderationMetadata` |
| windows | `windows/worldWritableWarning` |
| windowsSandbox | `windowsSandbox/setupCompleted` |

## Supported Requests (CodexMonitor to app-server)

- `account/login/cancel`
- `account/login/start`
- `account/rateLimits/read`
- `account/read`
- `app/list`
- `collaborationMode/list`
- `experimentalFeature/list`
- `initialize`
- `mcpServerStatus/list`
- `model/list`
- `review/start`
- `skills/list`
- `thread/archive`
- `thread/compact/start`
- `thread/fork`
- `thread/items/list`
- `thread/list`
- `thread/name/set`
- `thread/read`
- `thread/resume`
- `thread/start`
- `thread/turns/list`
- `turn/interrupt`
- `turn/start`
- `turn/steer`

- `initialize` negotiates `experimentalApi`. The client follows with the `initialized` notification.
- `account/read` sends `{}`. An explicit null account overrides cached login data. A missing session or an RPC error can use the local account fallback.
- `skills/list` sends `cwds: [workspacePath]` and `forceReload: true`. The UI selects the matching normalized cwd and ignores superseded responses. The backend broadcasts unscoped `skills/changed` notifications to all workspaces sharing the process.
- Inline review sends `review/start` on the selected thread. Detached review starts an inactive thread in the same workspace and sends `review/start` with `delivery: "inline"` there. Parent linking, titles and start/exit notices are handled in the client.
- `turn/start` forwards the optional `serviceTier` override (`"fast"` or `null`) alongside `model`, `effort` and `collaborationMode`.

### Configuration and model capabilities

- `experimentalFeature/list` uses `cursor` and `limit`. The client keeps `stage`, `enabled` and `defaultEnabled` separate from global TOML overrides. Apps availability follows the connected CLI report. Removed and deprecated features are excluded from dynamic controls. Agents owns the V2 control and shows the deprecated V1 fallback separately.
- `model/list` follows `nextCursor` in the shared backend. The client retains `multiAgentVersion` including `disabled`, `v1`, `v2`, null and unknown names, plus `supportsPersonality`, `supportedReasoningEfforts` and `defaultReasoningEffort`. The 0.179.0 schema deprecates personality selection. Roles inherit the model and effort by default.
- `collaborationMode/list` supplies Plan and Default independently of the removed `features.collaboration_modes` switch. The application follow-up preference, single-message reversal and active turn determine steering.
The [isolated configuration probe](../scripts/probe-codex-config.mjs) calls `config/read`. The application reads the global file on the selected host to distinguish explicit settings from inheritance. Configuration warnings are checked by the probe. See the [configuration runbook](multi-agent-sync-runbook.md) for precedence and verification.

### Conversation history

The desktop and TCP daemon adapters use the same shared core. The frontend
routes `list_thread_turns` and `list_thread_items` through `src/services/tauri.ts`.
These calls are independent of sidebar pagination via `thread/list`.

- `thread/resume` and `thread/fork` send `excludeTurns: true`. Empty inline turns are expected. The fork response supplies the child ID. Loading or retrying a child never forks the parent again. A newly started thread can send its first prompt before any history exists.
- For paginated storage, the first read pairs five recent `thread/turns/list` headers (`itemsView: "notLoaded"`) with up to 50 raw `thread/items/list` entries across turns. Entries carry `turnId` and `item`. Both requests use descending order. Each uses its own inclusive resume anchor (`turnsBackwardsCursor` or `itemsBackwardsCursor`) when available. Older pages use only that list’s `nextCursor`.
- Legacy storage reads five full turns per page with `itemsView: "full"`. Turn order is reversed for display and item order within each turn is preserved. An unknown mode starts on the paginated path. Only an item RPC error with code `-32601` and a successful turns query permit fallback. Transport failures and other RPC errors remain retryable. The legacy path uses the turns anchor.
- `useThreadHistory.ts` coordinates requests by workspace, thread and generation. `threadHistorySlice.ts` merges at commit time. Early pages leave current turn state and previews alone. Persisted items retain their turn IDs. Completed legacy turns can have synthetic `item-N` IDs, so matching live rows within that turn also uses row kind and occurrence.
- Scrolling toward the top or selecting **Load earlier messages** reads one page. Empty or non-renderable pages with a fresh cursor require a manual request. Exhausted or repeated cursors stop pagination. The local scrollback cap defaults to 200 items. Raising a reached cap allows a fresh first-page read. Unlimited retains loaded pages on demand.
- Images and tool outputs use the regular inline representation and existing display limits. Deferred output retrieval, `thread/items/read` and cross-resume page caching are outside this path.

See the [App Server history API](https://learn.chatgpt.com/docs/app-server) and
`scripts/probe-thread-history.mjs` for the isolated protocol checks.

## Missing Client Requests

| Group | Methods |
| --- | --- |
| Other | `fuzzyFileSearch`, `getAuthStatus`, `getConversationSummary`, `gitDiffToRemote` |
| account | `account/bedrock/checkGovCloudRequirements`, `account/bedrock/discover`, `account/bedrock/setup`, `account/gatewayOAuth/cancel`, `account/gatewayOAuth/login`, `account/gatewayOAuth/read`, `account/gcp/setup`, `account/logout`, `account/rateLimitResetCredit/consume`, `account/securitySetup/read`, `account/sendAddCreditsNudgeEmail`, `account/usage/read`, `account/voiceSettings/read`, `account/voiceSettings/write`, `account/workspaceMessages/read` |
| accountSession | `accountSession/add`, `accountSession/list`, `accountSession/switch` |
| app | `app/installed`, `app/read` |
| command | `command/exec`, `command/exec/resize`, `command/exec/terminate`, `command/exec/write` |
| config | `config/batchWrite`, `config/mcpServer/reload`, `config/read`, `config/value/write` |
| configRequirements | `configRequirements/read` |
| environment | `environment/add`, `environment/info`, `environment/status` |
| experimentalFeature | `experimentalFeature/enablement/set` |
| externalAgentConfig | `externalAgentConfig/detect`, `externalAgentConfig/import`, `externalAgentConfig/import/readHistories`, `externalAgentConfig/import/recordHistory` |
| feedback | `feedback/save`, `feedback/upload` |
| fs | `fs/copy`, `fs/createDirectory`, `fs/createUniqueDirectory`, `fs/getMetadata`, `fs/readDirectory`, `fs/readFile`, `fs/remove`, `fs/unwatch`, `fs/watch`, `fs/writeFile` |
| fuzzyFileSearch | `fuzzyFileSearch/sessionStart`, `fuzzyFileSearch/sessionStop`, `fuzzyFileSearch/sessionUpdate` |
| hooks | `hooks/list` |
| marketplace | `marketplace/add`, `marketplace/remove`, `marketplace/upgrade` |
| mcpServer | `mcpServer/event/stream/start`, `mcpServer/event/stream/stop`, `mcpServer/oauth/login`, `mcpServer/resource/read`, `mcpServer/tool/call` |
| memory | `memory/reset`, `memory/status` |
| mock | `mock/experimentalMethod` |
| modelProvider | `modelProvider/capabilities/read`, `modelProvider/config/write`, `modelProvider/default/set`, `modelProvider/list` |
| permissionProfile | `permissionProfile/list` |
| plugin | `plugin/install`, `plugin/installed`, `plugin/list`, `plugin/read`, `plugin/reconcile`, `plugin/search`, `plugin/share/checkout`, `plugin/share/delete`, `plugin/share/list`, `plugin/share/save`, `plugin/share/updateTargets`, `plugin/skill/read`, `plugin/uninstall` |
| process | `process/kill`, `process/resizePty`, `process/spawn`, `process/writeStdin` |
| project | `project/create`, `project/delete`, `project/import`, `project/list`, `project/move`, `project/read`, `project/update` |
| remoteControl | `remoteControl/client/list`, `remoteControl/client/revoke`, `remoteControl/disable`, `remoteControl/enable`, `remoteControl/pairing/start`, `remoteControl/pairing/status`, `remoteControl/status/read` |
| rollout | `rollout/compress` |
| server | `server/diagnostics` |
| skills | `skills/config/write`, `skills/extraRoots/set` |
| thread | `thread/approveGuardianDeniedAction`, `thread/attachment/add`, `thread/attachment/list`, `thread/attachment/remove`, `thread/attachmentOwner/list`, `thread/backgroundTerminals/clean`, `thread/backgroundTerminals/list`, `thread/backgroundTerminals/terminate`, `thread/decrement_elicitation`, `thread/delete`, `thread/environment/attach`, `thread/goal/clear`, `thread/goal/get`, `thread/goal/set`, `thread/guardianReview`, `thread/images/read`, `thread/increment_elicitation`, `thread/inject_items`, `thread/items/read`, `thread/loaded/list`, `thread/memory/read`, `thread/memoryMode/set`, `thread/metadata/list`, `thread/metadata/update`, `thread/prediction/request`, `thread/prepareApprovedPlan`, `thread/queue/add`, `thread/queue/delete`, `thread/queue/list`, `thread/queue/reorder`, `thread/queue/start`, `thread/queue/update`, `thread/readState/update`, `thread/realtime/appendAudio`, `thread/realtime/appendSpeech`, `thread/realtime/appendText`, `thread/realtime/list`, `thread/realtime/listVoices`, `thread/realtime/start`, `thread/realtime/stop`, `thread/revert`, `thread/sample`, `thread/sample/cancel`, `thread/search`, `thread/search/cancel`, `thread/search/stream`, `thread/search/stream/cancel`, `thread/searchOccurrences`, `thread/section/move`, `thread/settings/update`, `thread/shellCommand`, `thread/timeline/list`, `thread/unarchive`, `thread/unsubscribe` |
| threadSection | `threadSection/create`, `threadSection/delete`, `threadSection/list`, `threadSection/update` |
| turn | `turn/settings/update` |
| userVerification | `userVerification/cancel`, `userVerification/delete`, `userVerification/enroll`, `userVerification/status`, `userVerification/verify` |
| windowsSandbox | `windowsSandbox/readiness`, `windowsSandbox/setupStart` |

## Server Requests (app-server to CodexMonitor)

### Supported

- `item/commandExecution/requestApproval`
- `item/fileChange/requestApproval`
- `item/permissions/requestApproval`
- `item/tool/requestUserInput`
- `mcpServer/elicitation/request`

### Unsupported

- `account/chatgptAuthTokens/refresh`
- `applyPatchApproval`
- `attestation/generate`
- `execCommandApproval`
- `item/tool/call`

## Protocol comparison workflow

1. Verify the target version with `codex --version`. Export the protocol into a temporary directory with `codex app-server generate-ts --experimental --out "$schema_dir"`.
2. Compare the method unions in `ServerNotification.ts`, `ServerRequest.ts` and `ClientRequest.ts` against the frontend routing constants, approval handling and the Rust `send_request_for_workspace` calls. Include the initialization handshake in `backend/app_server.rs`.
3. Check the generated `v2/*Params.ts`, `v2/*Response.ts` and notification types. Compare field naming, nullability and wire values with the client parsers and response builders.
4. For a local upstream checkout use the matching release tag in `../Codex`. Inspect `codex-rs/app-server-protocol/src/protocol/common.rs`, the v2 types under `protocol/` and the notification emitters under `codex-rs/app-server/src/`.
5. Exercise changed methods against isolated app-server sessions and run project regression tests before updating this inventory.

## Related behavior

- Conversation items flow through `useThreadTurnEvents.ts` or `useThreadItemEvents.ts`, then the thread reducer and `Messages.tsx`. Some notifications belong in toasts, settings or debug output instead.
- `turn/diff/updated` reaches `useThreadTurnEvents.ts` through the app event router. The reducer stores the diff in `turnDiffByThread` for consumers of `useThreads.ts`.
- Steering requires a processing thread and an active turn ID. The removed `features.steer` flag has no effect. If `turn/steer` fails, CodexMonitor clears stale turn state when applicable, reports the error and returns `steer_failed`. The composer queue handles local fallback in `useQueuedSend`. Direct callers do not automatically start a new turn.
- `set_codex_feature_flag` and `set_agents_core_settings` are CodexMonitor commands for explicit file edits. `update_app_settings` only saves client preferences.
