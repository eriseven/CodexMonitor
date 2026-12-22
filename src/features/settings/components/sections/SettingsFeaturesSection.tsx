import type { FeatureControl } from "@settings/hooks/useSettingsFeaturesSection";
import {
  SettingsSection,
  SettingsSubsection,
  SettingsToggleRow,
  SettingsToggleSwitch,
} from "@/features/design-system/components/settings/SettingsPrimitives";
import type { SettingsFeaturesSectionProps } from "@settings/hooks/useSettingsFeaturesSection";
import { fileManagerName, openInFileManagerLabel } from "@utils/platformPaths";

const FEATURE_DESCRIPTION_FALLBACKS: Record<string, string> = {
  undo: "Create a ghost commit at each turn.",
  shell_tool: "Enable the default shell tool.",
  unified_exec: "Use the single unified PTY-backed exec tool.",
  shell_snapshot: "Enable shell snapshotting.",
  js_repl: "Enable JavaScript REPL tools backed by a persistent Node kernel.",
  js_repl_tools_only: "Only expose js_repl tools directly to the model.",
  web_search_request: "Deprecated. Use top-level web_search instead.",
  web_search_cached: "Deprecated. Use top-level web_search instead.",
  search_tool: "Removed legacy search flag kept for backward compatibility.",
  runtime_metrics: "Enable runtime metrics snapshots via a manual reader.",
  sqlite: "Persist rollout metadata to a local SQLite database.",
  memory_tool: "Enable startup memory extraction and memory consolidation.",
  child_agents_md: "Append additional AGENTS.md guidance to user instructions.",
  apply_patch_freeform: "Include the freeform apply_patch tool.",
  use_linux_sandbox_bwrap: "Use the bubblewrap-based Linux sandbox pipeline.",
  request_rule: "Allow approval requests and exec rule proposals.",
  experimental_windows_sandbox:
    "Removed Windows sandbox flag kept for backward compatibility.",
  elevated_windows_sandbox:
    "Removed elevated Windows sandbox flag kept for backward compatibility.",
  remote_models: "Refresh remote models before AppReady.",
  powershell_utf8: "Enforce UTF-8 output in PowerShell.",
  enable_request_compression: "Compress streaming request bodies sent to codex-backend.",
  apps: "Enable ChatGPT Apps integration.",
  apps_mcp_gateway: "Route Apps MCP calls through the configured gateway.",
  skill_mcp_dependency_install:
    "Allow prompting and installing missing MCP dependencies.",
  skill_env_var_dependency_prompt:
    "Prompt for missing skill environment variable dependencies.",
  multi_agent_v2: "V2 takes precedence over agents.enabled.",
  responses_websockets: "Use Responses API WebSocket transport for OpenAI by default.",
  responses_websockets_v2: "Enable Responses API WebSocket v2 mode.",
};

function formatFlag(enabled: boolean) {
  return enabled ? "On" : "Off";
}

export function FeatureRow({ control }: { control: FeatureControl }) {
  const { key, saved, runtime, disabled, onChange } = control;
  const label =
    runtime?.displayName?.trim() ||
    key
      .split("_")
      .map((part) => part[0]?.toUpperCase() + part.slice(1))
      .join(" ");
  const description =
    runtime?.description ||
    runtime?.announcement ||
    FEATURE_DESCRIPTION_FALLBACKS[key] ||
    `features.${key}`;
  const differs = runtime && saved != null && saved !== runtime.enabled;
  return (
    <SettingsToggleRow
      title={label}
      subtitle={
        <>
          <span>{description}</span>
          <div>
            {runtime
              ? `${runtime.stage} · Running ${formatFlag(runtime.enabled)} · Default ${formatFlag(runtime.defaultEnabled)}`
              : "CLI status unknown"}
          </div>
          {differs && (
            <div>
              {key === "unified_exec" && !saved
                ? "Codex 0.179.0 may still report Unified Exec on after a restart, even with a saved Off value."
                : "Reconnect or restart to reload the saved setting. Other overrides may apply."}
            </div>
          )}
        </>
      }
    >
      <select
        className="settings-select"
        aria-label={label}
        disabled={disabled}
        value={String(saved ?? "")}
        onChange={(event) =>
          onChange(event.target.value === "" ? null : event.target.value === "true")
        }
      >
        <option value="">{saved === null ? "Unavailable" : "Inherit"}</option>
        <option value="true">On</option>
        <option value="false">Off</option>
      </select>
    </SettingsToggleRow>
  );
}

export function SettingsFeaturesSection({
  appSettings,
  remote,
  hasFeatureWorkspace,
  featureError,
  retryConfig,
  featuresLoading,
  stableFeatures,
  experimentalFeatures,
  onOpenConfig,
  onUpdateAppSettings,
}: SettingsFeaturesSectionProps) {
  return (
    <SettingsSection
      title="Features"
      subtitle="Selections edit global config.toml. Running values come from the connected CLI. Reconnect or restart to reload changes."
    >
      {!remote && (
        <SettingsToggleRow
          title="Config file"
          subtitle={`Open the Codex config in ${fileManagerName()}.`}
        >
          <button type="button" className="ghost" onClick={onOpenConfig}>
            {openInFileManagerLabel()}
          </button>
        </SettingsToggleRow>
      )}
      <SettingsSubsection title="App preferences" />
      <SettingsToggleRow
        title="Pause queued messages when a response is required"
        subtitle="Keep queued messages paused while Codex is waiting for plan accept/changes or your answers."
      >
        <SettingsToggleSwitch
          pressed={appSettings.pauseQueuedMessagesWhenResponseRequired}
          onClick={() =>
            void onUpdateAppSettings({
              ...appSettings,
              pauseQueuedMessagesWhenResponseRequired:
                !appSettings.pauseQueuedMessagesWhenResponseRequired,
            })
          }
        />
      </SettingsToggleRow>
      {featureError && (
        <div className="settings-agents-error" role="alert">
          {featureError}
        </div>
      )}
      {retryConfig && (
        <button type="button" className="ghost" onClick={retryConfig}>
          Reload config
        </button>
      )}
      {featuresLoading && (
        <div className="settings-help">Loading Codex feature flags...</div>
      )}
      {!hasFeatureWorkspace && (
        <div className="settings-help">
          Connect a workspace to load Codex feature flags.
        </div>
      )}
      <SettingsSubsection
        title="Stable Features"
        subtitle="Global overrides for stable features."
      />
      {stableFeatures.map((control) => (
        <FeatureRow key={control.key} control={control} />
      ))}
      {experimentalFeatures.length > 0 && (
        <SettingsSubsection
          title="Experimental Features"
          subtitle="Preview and under-development features."
        />
      )}
      {experimentalFeatures.map((control) => (
        <FeatureRow key={control.key} control={control} />
      ))}
    </SettingsSection>
  );
}
