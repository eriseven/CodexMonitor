import { FeatureRow } from "./SettingsFeaturesSection";
import { useEffect, useMemo, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  MagicSparkleIcon,
  MagicSparkleLoaderIcon,
} from "@/features/shared/components/MagicSparkleIcon";
import type { SettingsAgentsSectionProps } from "@settings/hooks/useSettingsAgentsSection";
import { fileManagerName, openInFileManagerLabel } from "@utils/platformPaths";
import {
  SettingsSection,
  SettingsSubsection,
  SettingsToggleRow,
} from "@/features/design-system/components/settings/SettingsPrimitives";

function AgentLimit({
  label,
  saved,
  disabled,
  onSave,
}: {
  label: "max threads" | "max depth";
  saved: string;
  disabled: boolean;
  onSave: (value: string | null) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(saved);
  useEffect(() => setDraft(saved), [saved]);
  const threads = label === "max threads";
  const min = threads ? 1n : -2147483648n;
  const max = threads ? 9223372036854775807n : 2147483647n;
  const number = /^-?\d+$/.test(draft) ? BigInt(draft) : null;
  const valid = number !== null && number >= min && number <= max;
  const save = async (next: string | null) => {
    if (!(await onSave(next))) setDraft(saved);
  };
  return (
    <div className="settings-agents-actions">
      <div className="settings-agents-stepper" role="group" aria-label={label}>
        <button
          type="button"
          className="ghost settings-agents-stepper-button"
          disabled={disabled || !valid || number <= min}
          aria-label={`Decrease ${label}`}
          onClick={() => number !== null && void save(String(number - 1n))}
        >
          ▼
        </button>
        <input
          className="settings-input settings-agents-stepper-value"
          placeholder="Inherit"
          aria-label={`Configured ${label}`}
          value={draft}
          maxLength={20}
          disabled={disabled}
          aria-invalid={draft !== "" && !valid}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && valid) void save(draft);
            if (event.key === "Escape") setDraft(saved);
          }}
        />
        <button
          type="button"
          className="ghost settings-agents-stepper-button"
          disabled={disabled || !valid || number >= max}
          aria-label={`Increase ${label}`}
          onClick={() => number !== null && void save(String(number + 1n))}
        >
          ▲
        </button>
      </div>
      {draft !== saved && (
        <button
          type="button"
          className="ghost"
          disabled={disabled || !valid}
          onClick={() => void save(draft)}
        >
          Save
        </button>
      )}
      <button
        type="button"
        className="ghost"
        disabled={disabled || !saved}
        aria-label={`Inherit ${label}`}
        onClick={() => void save(null)}
      >
        Inherit
      </button>
      {draft && !valid && (
        <span className="settings-agents-error">
          Enter an integer from {String(min)} to {String(max)}.
        </span>
      )}
    </div>
  );
}

export function SettingsAgentsSection({
  settings,
  multiAgentV2,
  legacyRuntime,
  featureError,
  remote,
  isLoading,
  isUpdatingCore,
  creatingAgent,
  updatingAgentName,
  deletingAgentName,
  readingConfigAgentName,
  writingConfigAgentName,
  createDescriptionGenerating,
  editDescriptionGenerating,
  error,
  onRefresh,
  onSetMultiAgentEnabled,
  onSetMaxThreads,
  onSetMaxDepth,
  onCreateAgent,
  onUpdateAgent,
  onDeleteAgent,
  onReadAgentConfig,
  onWriteAgentConfig,
  onGenerateCreateDescription,
  onGenerateEditDescription,
  modelOptions,
  modelOptionsLoading,
  modelOptionsError,
}: SettingsAgentsSectionProps) {
  const [openPathError, setOpenPathError] = useState<string | null>(null);
  const coreDisabled = !settings?.featureFlags || isUpdatingCore || isLoading;

  const [createName, setCreateName] = useState("");
  const [createDescription, setCreateDescription] = useState("");
  const [createDeveloperInstructions, setCreateDeveloperInstructions] = useState("");
  const [createModel, setCreateModel] = useState("");
  const [createReasoningEffort, setCreateReasoningEffort] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);

  const [editingName, setEditingName] = useState<string | null>(null);
  const [pendingDeleteAgentName, setPendingDeleteAgentName] = useState<string | null>(
    null,
  );
  const [editNameDraft, setEditNameDraft] = useState("");
  const [originalDescription, setOriginalDescription] = useState("");
  const [editDescriptionDraft, setEditDescriptionDraft] = useState("");
  const [editDeveloperInstructionsDraft, setEditDeveloperInstructionsDraft] =
    useState("");
  const [renameManagedFile, setRenameManagedFile] = useState(true);
  const [editError, setEditError] = useState<string | null>(null);

  const [configEditorAgentName, setConfigEditorAgentName] = useState<string | null>(null);
  const [configEditorContent, setConfigEditorContent] = useState("");
  const [configEditorDirty, setConfigEditorDirty] = useState(false);
  const canGenerateCreateFromName = createName.trim().length > 0;
  const [loadedConfig, setLoadedConfig] = useState("");

  const selectedCreateModel = useMemo(
    () => modelOptions.find((option) => option.model === createModel) ?? null,
    [createModel, modelOptions],
  );

  const displayedModel =
    selectedCreateModel ?? modelOptions.find((model) => model.isDefault);
  const createReasoningOptions = useMemo(() => {
    if (!selectedCreateModel) {
      return [];
    }
    const supported = selectedCreateModel.supportedReasoningEfforts
      .map((option) => option.reasoningEffort.trim())
      .filter((value) => value.length > 0);
    if (supported.length > 0) {
      return Array.from(new Set(supported));
    }
    const fallback = selectedCreateModel.defaultReasoningEffort?.trim() ?? "";
    return fallback ? [fallback] : [];
  }, [selectedCreateModel]);

  useEffect(() => {
    if (!modelOptionsLoading && createModel && !selectedCreateModel) {
      setCreateModel("");
      setCreateReasoningEffort("");
    } else if (
      !modelOptionsLoading &&
      !createReasoningOptions.includes(createReasoningEffort)
    ) {
      setCreateReasoningEffort("");
    }
  }, [
    createModel,
    createReasoningEffort,
    createReasoningOptions,
    modelOptionsLoading,
    selectedCreateModel,
  ]);

  const handleOpenPath = async (path: string) => {
    if (remote) return;
    setOpenPathError(null);
    try {
      await revealItemInDir(path);
    } catch (openError) {
      setOpenPathError(
        openError instanceof Error ? openError.message : "Unable to open path.",
      );
    }
  };

  const handleCreateAgent = async () => {
    const name = createName.trim();
    if (!name) {
      setCreateError("Agent name is required.");
      return;
    }
    setCreateError(null);
    const success = await onCreateAgent({
      name,
      description: createDescription.trim() || null,
      developerInstructions: createDeveloperInstructions.trim() || null,
      template: "blank",
      model: selectedCreateModel?.model ?? null,
      reasoningEffort: createReasoningOptions.includes(createReasoningEffort)
        ? createReasoningEffort
        : null,
    });
    if (success) {
      setCreateName("");
      setCreateModel("");
      setCreateDescription("");
      setCreateDeveloperInstructions("");
      setCreateReasoningEffort("");
    }
  };

  const startEditing = (
    agent: NonNullable<SettingsAgentsSectionProps["settings"]>["agents"][number],
  ) => {
    setEditingName(agent.name);
    setEditNameDraft(agent.name);
    setOriginalDescription(agent.description ?? "");
    setEditDescriptionDraft(agent.description ?? "");
    setEditDeveloperInstructionsDraft(agent.developerInstructions ?? "");
    setRenameManagedFile(true);
    setEditError(null);
  };

  const handleUpdateAgent = async () => {
    if (!editingName) {
      return;
    }
    const nextName = editNameDraft.trim();
    if (!nextName) {
      setEditError("Agent name is required.");
      return;
    }
    const editingAgent =
      settings?.agents.find((agent) => agent.name === editingName) ?? null;
    const previousDeveloperInstructions =
      editingAgent?.developerInstructions?.trim() ?? "";
    const nextDeveloperInstructions = editDeveloperInstructionsDraft.trim();
    const developerInstructionsChanged =
      nextDeveloperInstructions !== previousDeveloperInstructions;
    setEditError(null);
    const updateInput: Parameters<typeof onUpdateAgent>[0] = {
      originalName: editingName,
      name: nextName,
      description: editDescriptionDraft.trim() || null,
      keepDescription: editDescriptionDraft.trim() === originalDescription,
      renameManagedFile,
    };
    if (developerInstructionsChanged) {
      // Send only when explicitly changed so metadata edits don't depend on parsing
      // potentially-invalid per-agent config TOML files.
      updateInput.developerInstructions = editDeveloperInstructionsDraft;
    }
    const success = await onUpdateAgent(updateInput);
    if (success) {
      if (configEditorAgentName === editingName) {
        setConfigEditorAgentName(nextName);
      }
      setEditingName(null);
    }
  };

  const handleDeleteAgent = (name: string) => {
    setPendingDeleteAgentName(name);
  };

  const handleConfirmDeleteAgent = async (name: string) => {
    const success = await onDeleteAgent({ name, deleteManagedFile: true });
    if (!success) {
      return;
    }
    setPendingDeleteAgentName((current) => (current === name ? null : current));
    if (configEditorAgentName === name) {
      setConfigEditorAgentName(null);
      setConfigEditorContent("");
      setConfigEditorDirty(false);
    }
  };

  const handleOpenConfigEditor = async (agentName: string) => {
    const content = await onReadAgentConfig(agentName);
    if (content == null) {
      return;
    }
    setConfigEditorAgentName(agentName);
    setConfigEditorContent(content);
    setLoadedConfig(content);
    setConfigEditorDirty(false);
  };

  const handleSaveConfigEditor = async () => {
    if (!configEditorAgentName) {
      return;
    }
    const success = await onWriteAgentConfig(
      configEditorAgentName,
      configEditorContent,
      loadedConfig,
    );
    if (success) {
      setLoadedConfig(configEditorContent);
      setConfigEditorDirty(false);
    }
  };

  return (
    <SettingsSection
      title="Agents"
      subtitle="Edit global defaults and roles. Reconnect or restart to reload saved changes."
    >
      <div className="settings-help settings-agents-builtins-help">
        Built-in roles from Codex are still available: <code>default</code>,{" "}
        <code>explorer</code>, and <code>worker</code>.
      </div>

      <SettingsToggleRow
        title="Config file"
        subtitle={
          remote ? (
            "Global configuration on the remote backend."
          ) : (
            <>Open global Codex config in {fileManagerName()}.</>
          )
        }
      >
        <div className="settings-agents-actions">
          <button
            type="button"
            className="ghost"
            onClick={onRefresh}
            disabled={isLoading}
          >
            Refresh
          </button>
          {!remote && (
            <button
              type="button"
              className="ghost"
              onClick={() => settings && void handleOpenPath(settings.configPath)}
              disabled={!settings}
            >
              {openInFileManagerLabel()}
            </button>
          )}
        </div>
      </SettingsToggleRow>

      {error && (
        <div className="settings-agents-error" role="alert">
          {error}
        </div>
      )}
      {settings && !settings.featureFlags && (
        <div className="settings-help">
          Update the daemon to edit individual settings.
        </div>
      )}
      <SettingsToggleRow
        title="Multi-agent"
        subtitle="Global agents.enabled setting. The CLI defaults to on."
      >
        <select
          className="settings-select"
          aria-label="Multi-agent"
          disabled={coreDisabled}
          value={String(settings?.configuredEnabled ?? "")}
          onChange={(event) =>
            void onSetMultiAgentEnabled(
              event.target.value === "" ? null : event.target.value === "true",
            )
          }
        >
          <option value="">{settings?.featureFlags ? "Inherit" : "Unavailable"}</option>
          <option value="true">On</option>
          <option value="false">Off</option>
        </select>
      </SettingsToggleRow>
      {multiAgentV2 && <FeatureRow control={multiAgentV2} />}
      {featureError && featureError !== error && (
        <div className="settings-agents-error">{featureError}</div>
      )}
      {(multiAgentV2?.saved || multiAgentV2?.runtime?.enabled) && (
        <div className="settings-help">
          V2 is enabled in the saved or running configuration. Setting agents.enabled to
          Off alone cannot disable subagents.
        </div>
      )}
      {legacyRuntime && (
        <div className="settings-help">
          V1 fallback flag · {legacyRuntime.stage} · Running{" "}
          {legacyRuntime.enabled ? "On" : "Off"}
        </div>
      )}
      {settings?.legacyMultiAgent != null && (
        <div className="settings-help">
          Deprecated features.multi_agent is {settings.legacyMultiAgent ? "on" : "off"}.
          It only affects the V1 fallback.
        </div>
      )}
      <SettingsToggleRow
        title="Max Threads"
        subtitle={
          <>
            Maximum concurrent agent threads per session. Inherit uses the backend
            default.
            {settings?.legacyMaxThreads &&
              " Editing this limit migrates the legacy max_threads alias."}
          </>
        }
      >
        <AgentLimit
          label="max threads"
          saved={settings?.configuredMaxThreads ?? ""}
          disabled={coreDisabled}
          onSave={onSetMaxThreads}
        />
      </SettingsToggleRow>
      <SettingsToggleRow
        title="Max Depth"
        subtitle="Nesting limit for V1. V2 ignores this setting."
      >
        <AgentLimit
          label="max depth"
          saved={String(settings?.configuredMaxDepth ?? "")}
          disabled={coreDisabled}
          onSave={(next) => onSetMaxDepth(next === null ? null : Number(next))}
        />
      </SettingsToggleRow>

      <SettingsSubsection
        title="Create Agent"
        subtitle={
          <>
            Add a custom role under <code>[agents.&lt;name&gt;]</code> and create its
            config file.
          </>
        }
      />
      <div className="settings-field settings-agents-form">
        <div className="settings-agents-description-row">
          <label className="settings-label" htmlFor="settings-agent-create-name">
            Name
          </label>
          <button
            type="button"
            className="ghost settings-icon-button settings-agents-generate-button"
            onClick={() => {
              if (createDescriptionGenerating || !canGenerateCreateFromName) {
                return;
              }
              void (async () => {
                const generated = await onGenerateCreateDescription({
                  name: createName,
                  description: createDescription,
                  developerInstructions: createDeveloperInstructions,
                });
                if (generated != null) {
                  if (generated.description.trim().length > 0) {
                    setCreateDescription(generated.description);
                  }
                  if (generated.developerInstructions.trim().length > 0) {
                    setCreateDeveloperInstructions(generated.developerInstructions);
                  }
                }
              })();
            }}
            disabled={
              creatingAgent || createDescriptionGenerating || !canGenerateCreateFromName
            }
            title="Generate description and developer instructions with AI"
            aria-label="Generate fields for new agent"
          >
            {createDescriptionGenerating ? (
              <MagicSparkleLoaderIcon className="settings-agents-generate-loader" />
            ) : (
              <MagicSparkleIcon />
            )}
          </button>
        </div>
        <input
          id="settings-agent-create-name"
          className="settings-input"
          value={createName}
          onChange={(event) => setCreateName(event.target.value)}
          placeholder="researcher"
          disabled={creatingAgent}
        />
        <label className="settings-label" htmlFor="settings-agent-create-description">
          Description
        </label>
        <textarea
          id="settings-agent-create-description"
          className="settings-agents-textarea settings-agents-textarea--compact"
          value={createDescription}
          onChange={(event) => setCreateDescription(event.target.value)}
          placeholder="Defaults to the role name."
          rows={2}
          disabled={creatingAgent}
        />
        <label
          className="settings-label"
          htmlFor="settings-agent-create-developer-instructions"
        >
          Developer instructions
        </label>
        <textarea
          id="settings-agent-create-developer-instructions"
          className="settings-agents-textarea"
          value={createDeveloperInstructions}
          onChange={(event) => setCreateDeveloperInstructions(event.target.value)}
          placeholder="Multiline per-agent developer instructions."
          disabled={creatingAgent}
        />
        <div className="settings-agents-model-row">
          <div className="settings-agents-model-field settings-agents-model-field--model">
            <span className="settings-agents-inline-label">model:</span>
            <select
              id="settings-agent-create-model"
              className="settings-select settings-select--compact"
              value={createModel}
              onChange={(event) => setCreateModel(event.target.value)}
              disabled={creatingAgent}
              aria-label="Agent model"
            >
              <option value="">Inherit model</option>
              {modelOptions.map((option) => (
                <option key={option.model} value={option.model}>
                  {option.model}
                </option>
              ))}
            </select>
          </div>
          <span className="settings-agents-inline-separator" aria-hidden>
            |
          </span>
          <div className="settings-agents-model-field settings-agents-model-field--effort">
            <span className="settings-agents-inline-label">reasoning:</span>
            <select
              id="settings-agent-create-effort"
              className="settings-select settings-select--compact"
              value={createReasoningEffort}
              onChange={(event) => setCreateReasoningEffort(event.target.value)}
              disabled={creatingAgent || createReasoningOptions.length === 0}
              aria-label="Agent reasoning effort"
            >
              <option value="">Inherit effort</option>
              {createReasoningOptions.map((effort) => (
                <option key={effort} value={effort}>
                  {effort}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="settings-agents-actions">
          <button
            type="button"
            className="ghost"
            disabled={
              creatingAgent ||
              !settings?.featureFlags ||
              (modelOptionsLoading && !!createModel)
            }
            onClick={() => void handleCreateAgent()}
          >
            {creatingAgent ? "Creating..." : "Create Agent"}
          </button>
        </div>
        {modelOptions.length === 0 && (
          <div className="settings-help">
            {modelOptionsLoading
              ? "Loading workspace model capabilities."
              : "Model capabilities unavailable. New roles inherit the model and effort."}
          </div>
        )}
        {displayedModel && (
          <div className="settings-help">
            {selectedCreateModel ? "Selected model" : "Catalog default"}{" "}
            {displayedModel.model}
            {" · "}Multi-agent {displayedModel.multiAgentVersion ?? "unknown"}
            {" · "}Personality{" "}
            {displayedModel.supportsPersonality == null
              ? "unknown"
              : displayedModel.supportsPersonality
                ? "supported"
                : "unsupported"}
            {" · "}Default effort {displayedModel.defaultReasoningEffort ?? "unknown"}.
            Tool availability depends on the running CLI and its configuration.
          </div>
        )}
        {modelOptionsError && <div className="settings-help">{modelOptionsError}</div>}
        {createError && <div className="settings-agents-error">{createError}</div>}
      </div>

      <SettingsSubsection
        title="Configured Agents"
        subtitle="Manage custom roles and their per-agent config files."
      />

      {settings && settings.agents.length === 0 && !isLoading && (
        <div className="settings-help">No custom agents configured yet.</div>
      )}

      {settings?.agents.map((agent) => {
        const isEditing = editingName === agent.name;
        const isPendingDelete = pendingDeleteAgentName === agent.name;
        const isUpdating = updatingAgentName === agent.name;
        const isDeleting = deletingAgentName === agent.name;
        const isReadingConfig = readingConfigAgentName === agent.name;
        const isWritingConfig = writingConfigAgentName === agent.name;
        const isConfigEditorOpen = configEditorAgentName === agent.name;
        const canGenerateEditFromName = editNameDraft.trim().length > 0;
        return (
          <div className="settings-field settings-agent-card" key={agent.name}>
            <div className="settings-agent-card-header">
              <div>
                <div className="settings-toggle-title">{agent.name}</div>
                <div className="settings-toggle-subtitle">
                  {agent.description || "No description."}
                </div>
              </div>
            </div>

            <div className="settings-help settings-help-inline">
              <code>{agent.configFile || "(missing config_file)"}</code>
            </div>
            <div className="settings-agents-actions">
              {!isPendingDelete && (
                <>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => startEditing(agent)}
                    disabled={isUpdating || isDeleting}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => handleDeleteAgent(agent.name)}
                    disabled={isUpdating || isDeleting}
                  >
                    Delete
                  </button>
                </>
              )}
              {!remote && (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => void handleOpenPath(agent.resolvedPath)}
                >
                  {openInFileManagerLabel()}
                </button>
              )}
              <button
                type="button"
                className="ghost"
                onClick={() => void handleOpenConfigEditor(agent.name)}
                disabled={!agent.managedByApp || isReadingConfig || isWritingConfig}
              >
                {isReadingConfig ? "Opening..." : "Edit File"}
              </button>
              {!agent.managedByApp && (
                <span className="settings-help settings-help-inline">External path</span>
              )}
            </div>
            {isPendingDelete && (
              <div className="settings-agents-actions">
                <span className="settings-help settings-help-inline">
                  Delete agent and managed config file?
                </span>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    setPendingDeleteAgentName(null);
                  }}
                  disabled={isDeleting}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => void handleConfirmDeleteAgent(agent.name)}
                  disabled={isDeleting}
                >
                  {isDeleting ? "Deleting..." : "Confirm Delete"}
                </button>
              </div>
            )}

            {isEditing && (
              <div className="settings-agents-edit-form">
                <div className="settings-agents-description-row">
                  <label
                    className="settings-label"
                    htmlFor={`settings-agent-edit-name-${agent.name}`}
                  >
                    Name
                  </label>
                  <button
                    type="button"
                    className="ghost settings-icon-button settings-agents-generate-button"
                    onClick={() => {
                      if (editDescriptionGenerating || !canGenerateEditFromName) {
                        return;
                      }
                      void (async () => {
                        const generated = await onGenerateEditDescription({
                          name: editNameDraft || agent.name,
                          description: editDescriptionDraft,
                          developerInstructions: editDeveloperInstructionsDraft,
                        });
                        if (generated != null) {
                          if (generated.description.trim().length > 0) {
                            setEditDescriptionDraft(generated.description);
                          }
                          if (generated.developerInstructions.trim().length > 0) {
                            setEditDeveloperInstructionsDraft(
                              generated.developerInstructions,
                            );
                          }
                        }
                      })();
                    }}
                    disabled={
                      isUpdating || editDescriptionGenerating || !canGenerateEditFromName
                    }
                    title="Generate description and developer instructions with AI"
                    aria-label={`Generate fields for ${agent.name}`}
                  >
                    {editDescriptionGenerating ? (
                      <MagicSparkleLoaderIcon className="settings-agents-generate-loader" />
                    ) : (
                      <MagicSparkleIcon />
                    )}
                  </button>
                </div>
                <input
                  id={`settings-agent-edit-name-${agent.name}`}
                  className="settings-input"
                  value={editNameDraft}
                  onChange={(event) => setEditNameDraft(event.target.value)}
                  disabled={isUpdating}
                />
                <label
                  className="settings-label"
                  htmlFor={`settings-agent-edit-description-${agent.name}`}
                >
                  Description
                </label>
                <textarea
                  id={`settings-agent-edit-description-${agent.name}`}
                  className="settings-agents-textarea settings-agents-textarea--compact"
                  value={editDescriptionDraft}
                  onChange={(event) => setEditDescriptionDraft(event.target.value)}
                  placeholder="Defaults to the role name."
                  rows={2}
                  disabled={isUpdating}
                />
                <label
                  className="settings-label"
                  htmlFor={`settings-agent-edit-developer-instructions-${agent.name}`}
                >
                  Developer instructions
                </label>
                <textarea
                  id={`settings-agent-edit-developer-instructions-${agent.name}`}
                  className="settings-agents-textarea"
                  value={editDeveloperInstructionsDraft}
                  onChange={(event) =>
                    setEditDeveloperInstructionsDraft(event.target.value)
                  }
                  placeholder="Multiline per-agent developer instructions."
                  disabled={isUpdating}
                />
                <label className="settings-checkbox">
                  <input
                    type="checkbox"
                    checked={renameManagedFile}
                    onChange={(event) => setRenameManagedFile(event.target.checked)}
                  />
                  Rename managed config file when agent name changes
                </label>
                <div className="settings-agents-actions">
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      setEditingName(null);
                      setEditError(null);
                    }}
                    disabled={isUpdating}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => void handleUpdateAgent()}
                    disabled={isUpdating}
                  >
                    {isUpdating ? "Saving..." : "Save"}
                  </button>
                </div>
                {editError && <div className="settings-agents-error">{editError}</div>}
              </div>
            )}

            {isConfigEditorOpen && (
              <div className="settings-field settings-agents-editor">
                <div className="settings-agents-header">
                  <div>
                    <div className="settings-toggle-title">{agent.name} config file</div>
                    <div className="settings-toggle-subtitle">
                      <code>{agent.configFile}</code>
                    </div>
                  </div>
                  <div className="settings-agents-actions">
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => {
                        setConfigEditorAgentName(null);
                        setConfigEditorDirty(false);
                      }}
                    >
                      Close
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => void handleSaveConfigEditor()}
                      disabled={
                        !configEditorDirty || writingConfigAgentName === agent.name
                      }
                    >
                      {isWritingConfig ? "Saving..." : "Save"}
                    </button>
                  </div>
                </div>
                <textarea
                  className="settings-agents-textarea"
                  value={configEditorContent}
                  onChange={(event) => {
                    setConfigEditorContent(event.target.value);
                    setConfigEditorDirty(true);
                  }}
                />
              </div>
            )}
          </div>
        );
      })}

      {isLoading && <div className="settings-help">Loading agents settings...</div>}
      {openPathError && <div className="settings-agents-error">{openPathError}</div>}
    </SettingsSection>
  );
}
