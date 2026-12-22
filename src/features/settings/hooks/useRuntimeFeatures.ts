import { useEffect, useState } from "react";
import type { CodexFeature, CodexFeatureStage } from "@/types";
import { getExperimentalFeatureList } from "@services/tauri";

function normalizeStage(value: unknown): CodexFeatureStage | null {
  const raw = String(value ?? "")
    .trim()
    .toLowerCase();
  if (raw === "underdevelopment" || raw === "under_development") {
    return "under_development";
  }
  if (raw === "beta" || raw === "experimental") {
    return "beta";
  }
  if (raw === "stable") {
    return "stable";
  }
  if (raw === "deprecated") {
    return "deprecated";
  }
  if (raw === "removed") {
    return "removed";
  }
  return null;
}

function normalizeFeature(item: unknown): CodexFeature | null {
  if (!item || typeof item !== "object") {
    return null;
  }
  const record = item as Record<string, unknown>;
  const name = String(record.name ?? "").trim();
  const stage = normalizeStage(record.stage);
  if (!name || !stage) {
    return null;
  }
  const displayName =
    typeof record.displayName === "string"
      ? record.displayName
      : typeof record.display_name === "string"
        ? record.display_name
        : null;
  const description = typeof record.description === "string" ? record.description : null;
  const announcement =
    typeof record.announcement === "string" ? record.announcement : null;
  const enabled = record.enabled;
  const defaultEnabled = record.defaultEnabled ?? record.default_enabled;
  if (typeof enabled !== "boolean" || typeof defaultEnabled !== "boolean") return null;
  return {
    name,
    stage,
    enabled,
    defaultEnabled,
    displayName,
    description,
    announcement,
  };
}

function parseFeaturePage(response: unknown): {
  data: CodexFeature[];
  nextCursor: string | null;
} {
  if (!response || typeof response !== "object") {
    throw new Error("Invalid feature response");
  }
  const root = response as Record<string, unknown>;
  const result =
    root.result && typeof root.result === "object"
      ? (root.result as Record<string, unknown>)
      : root;
  if (!Array.isArray(result.data)) throw new Error("Missing feature list");
  const dataRaw = result.data;
  const data = dataRaw
    .map((item) => normalizeFeature(item))
    .filter((item): item is CodexFeature => item !== null);
  const nextCursorRaw =
    typeof result.nextCursor === "string"
      ? result.nextCursor
      : typeof result.next_cursor === "string"
        ? result.next_cursor
        : null;
  return { data, nextCursor: nextCursorRaw };
}

type Runtime = { features: CodexFeature[]; error: string | null; loading: boolean };
const empty: Runtime = { features: [], error: null, loading: false };

export function useRuntimeFeatures(workspaceId: string | null, backend: string) {
  const [state, setState] = useState<Runtime>(empty);
  useEffect(() => {
    if (!workspaceId) {
      setState(empty);
      return;
    }
    let active = true;
    setState({ ...empty, loading: true });
    void (async () => {
      const features = new Map<string, CodexFeature>();
      const cursors = new Set<string>();
      let cursor: string | null = null;
      do {
        const response = await getExperimentalFeatureList(workspaceId, cursor, 100);
        if (!active) return;
        const page = parseFeaturePage(response);
        for (const item of page.data) features.set(item.name, item);
        cursor = page.nextCursor;
        if (cursor && cursors.has(cursor)) throw new Error("Repeated feature cursor");
        if (cursor) cursors.add(cursor);
      } while (cursor);
      setState({
        ...empty,
        features: [...features.values()].sort((a, b) => a.name.localeCompare(b.name)),
      });
    })().catch(() => {
      if (active) setState({ ...empty, error: "Unable to load CLI feature status." });
    });
    return () => {
      active = false;
    };
  }, [workspaceId, backend]);
  return state;
}
