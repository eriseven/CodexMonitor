import { useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type { AppSettings, CodexFeature } from "@/types";
import { getCodexConfigPath, setCodexFeatureFlag } from "@services/tauri";
import { useRuntimeFeatures } from "./useRuntimeFeatures";

const hidden = new Set([
  "personality",
  "collab",
  "steer",
  "collaboration_modes",
  "multi_agent",
  "multi_agent_v2",
]);

export type FeatureControl = {
  key: string;
  runtime?: CodexFeature;
  saved: boolean | undefined | null;
  disabled: boolean;
  onChange: (next: boolean | null) => void;
};

type Args = {
  appSettings: AppSettings;
  featureWorkspaceId: string | null;
  onUpdateAppSettings: (next: AppSettings) => Promise<void>;
  savedFlags?: Record<string, boolean> | null;
  configError: string | null;
  refreshConfig: () => Promise<void>;
};

export function useSettingsFeaturesSection({
  appSettings,
  featureWorkspaceId,
  onUpdateAppSettings,
  savedFlags,
  configError,
  refreshConfig,
}: Args) {
  const [writeError, setWriteError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const remote = appSettings.backendMode === "remote";
  const { features, loading, error } = useRuntimeFeatures(
    featureWorkspaceId,
    appSettings.remoteBackendHost,
  );
  const find = (key: string) => features.find((feature) => feature.name === key);
  const editable = (feature?: CodexFeature) =>
    feature?.stage !== "removed" && feature?.stage !== "deprecated";
  const control = (key: string): FeatureControl => ({
    key,
    saved: savedFlags ? savedFlags[key] : null,
    runtime: find(key),
    disabled: saving || !savedFlags || !editable(find(key)),
    onChange: async (next) => {
      setSaving(true);
      setWriteError(null);
      try {
        await setCodexFeatureFlag(key, next);
        await refreshConfig();
      } catch (reason) {
        setWriteError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        setSaving(false);
      }
    },
  });
  const visible = features.filter((item) => !hidden.has(item.name) && editable(item));
  const stable = visible
    .filter((item) => item.stage === "stable")
    .map((item) => item.name);
  for (const key of ["apps", "unified_exec"]) {
    if (!find(key)) stable.push(key);
  }
  const v2 = find("multi_agent_v2");
  return {
    appSettings,
    remote,
    onUpdateAppSettings,
    hasFeatureWorkspace: !!featureWorkspaceId,
    featureError: writeError ?? configError ?? error,
    retryConfig: configError ? refreshConfig : null,
    featuresLoading: loading,
    stableFeatures: stable.map(control),
    experimentalFeatures: visible
      .filter((item) => item.stage !== "stable")
      .map((item) => control(item.name)),
    multiAgentV2: editable(v2) ? control("multi_agent_v2") : null,
    legacyRuntime: find("multi_agent"),
    onOpenConfig: async () => {
      if (remote) return;
      try {
        await revealItemInDir(await getCodexConfigPath());
      } catch (reason) {
        setWriteError(reason instanceof Error ? reason.message : String(reason));
      }
    },
  };
}

export type SettingsFeaturesSectionProps = ReturnType<typeof useSettingsFeaturesSection>;
