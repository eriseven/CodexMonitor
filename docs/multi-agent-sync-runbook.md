# Multi-agent and configuration compatibility

The baseline is [Codex CLI 0.179.0](https://github.com/openai/codex/releases/tag/rust-v0.179.0).
Check the release's [configuration schema](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core/config.schema.json),
[feature definitions](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/features/src/lib.rs)
and locally generated app-server types. Use the matching tag in a sibling
`../Codex` checkout when available. The [configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference)
and [app-server documentation](https://learn.chatgpt.com/docs/app-server) can describe a different release.

## Ownership and routing

| Surface | Storage and behavior |
| --- | --- |
| Appearance, shortcuts, Queue/Steer and queue pausing | The client's `settings.json`. Reading and saving application preferences leaves CLI files alone. Legacy settings deserialize for compatibility. An explicit follow-up preference takes precedence over legacy migration. |
| Agents, Features and the raw TOML editor | Global `config.toml` under the selected backend's `CODEX_HOME`, falling back to that host's `~/.codex`. Remote failures propagate. Writes are never retried on disconnect. File-manager actions are local only. |
| Running features | The connected workspace's paginated `experimentalFeature/list` reports stage, enabled and defaultEnabled. An absent runtime or failed request leaves status unknown. Reconnect or restart to reload settings. Other layers can override them. |
| Model declarations | Paginated `model/list` reports multi-agent version, supported reasoning efforts, default effort and personality support. A model declaration alone cannot establish tool availability. |

## Editing rules

- Agents shows the saved `agents.enabled` override. Inherit removes it. The CLI default is on. Deprecated `features.multi_agent` affects the V1 fallback and remains read-only. The independent `features.multi_agent_v2` setting appears only in Agents. An enabled V2 flag takes precedence even over explicit `agents.enabled = false`.
- `agents.max_concurrent_threads_per_session` accepts positive TOML integers. `agents.max_threads` is an alias. Only an explicit concurrency edit migrates it. If both names exist, use the raw editor to keep one before making structured edits. Missing limits inherit backend defaults. `agents.max_depth` is a signed 32-bit V1 setting. V2 ignores it.
- The two concurrency keys, `enabled`, `max_depth`, `default_subagent_model`, `default_subagent_reasoning_effort`, `job_max_runtime_seconds` and `interrupt_message` are reserved under `[agents]`.
- Roles use `[agents.<name>]` and `config_file`. New roles use the role name when the description is blank. The CLI requires a description in the role or its file. Inherited model and effort omit the corresponding TOML entries. Only explicit choices set `model` and `model_reasoning_effort`. Managed files resolve under `agents/` without symlink traversal. External paths stay under user control. Removing a role leaves a shared file in place.
- Features edits `apps`, `unified_exec` and eligible dynamic keys independently. On the macOS 0.179.0 baseline, `config/read` can return `unified_exec = false` while a freshly started CLI still reports the feature on. Check both values. Removed `steer`, `collaboration_modes` and `personality` flags have no controls. Top-level `personality` remains untouched.
- Structured edits serialize within the backend process. Each reads the latest document and checks for intervening changes before replacement. Parse errors, conflicting aliases, unsupported table shapes and write failures surface to the caller. Raw editors send the originally loaded text as `expectedContent` to detect stale drafts. Refresh and reconcile before retrying. Separate writers can still race between the final check and filesystem replacement.

## Code and contract checks

1. Inspect `src-tauri/src/shared/{settings_core,config_toml_core,agents_config_core,files_core,codex_core}.rs`, the file policy and `src-tauri/src/codex/config.rs`. Compare the read-only feature list with deprecated and removed keys in `codex features list`.
2. Check the app adapters in `codex/mod.rs`, `files/mod.rs`, `settings/mod.rs` and the registry in `lib.rs`. Check `remote_backend/mod.rs` and the daemon's `rpc/codex.rs` and `rpc/workspace.rs`. Keep method names and wrappers aligned with `src/services/tauri.ts`.
3. `get_agents_settings` returns nullable configured fields, alias metadata and saved feature flags. Legacy numeric fields are compatibility values. `configuredMaxThreads` is decimal text to preserve integers beyond JavaScript's safe range. `set_agents_core_settings` takes an `input` with one `field` and `value`. The fields are `enabled`, `maxThreads` and `maxDepth`. A null value clears only that override. The legacy combined input remains accepted. `set_codex_feature_flag` takes `featureKey` and a boolean or explicit null `enabled`.
4. Check the settings hooks and sections for Agents, Features and Composer, `useRuntimeFeatures.ts`, `useSettingsDefaultModels.ts`, `modelListResponse.ts` and the active workspace wiring in `MainApp.tsx`. Check stale responses across workspace and host switches, failure recovery and the runtime mismatch hint.

## Isolated verification

Run in a temporary work directory with a fresh HOME and CODEX_HOME. Keep
build caches separate from CLI state. Omit account credentials. For protocol
inventory checks follow [the event reference](app-server-events.md).

```sh
schema_dir="$(mktemp -d)"
codex --version
codex features list
codex app-server generate-ts --experimental --out "$schema_dir"
npm run typecheck
npm run test
(cd src-tauri && cargo check --locked && cargo test --locked --lib && cargo test --locked --bin codex_monitor_daemon)
(cd src-tauri && cargo build --locked --bin codex_monitor_daemon)
node scripts/probe-codex-config.mjs
git diff --check
git status --short
```

Pass the debug daemon path as the script's first argument for a custom Cargo
target directory. The probe uses disposable directories, a loopback daemon with
a random test token and fresh stdio app-server processes. It runs
`codex app-server --strict-config --print-startup-config`, reads configuration
and warnings, and paginates features and models. It checks legacy and migrated
limits, V2 precedence inputs, inherited and explicit role files and restored
inheritance. It starts no inference turns.
