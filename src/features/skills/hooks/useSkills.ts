import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DebugEntry, SkillOption, WorkspaceInfo } from "@/types";
import { normalizeRootPath } from "@threads/utils/threadNormalize";
import { getSkillsList } from "@services/tauri";
import { subscribeAppServerEvents } from "@services/events";
import { isSkillsUpdateAvailableEvent } from "@utils/appServerEvents";

type UseSkillsOptions = {
  activeWorkspace: WorkspaceInfo | null;
  onDebug?: (entry: DebugEntry) => void;
};

export function useSkills({ activeWorkspace, onDebug }: UseSkillsOptions) {
  const workspaceId = activeWorkspace?.id;
  const path = activeWorkspace?.path;
  const isConnected = Boolean(activeWorkspace?.connected);
  const [snapshot, setSnapshot] = useState<{ key: string; skills: SkillOption[] } | null>(null);
  const key = JSON.stringify([workspaceId, path]);
  const latestRequest = useRef<symbol | null>(null);
  const debug = useRef(onDebug);
  debug.current = onDebug;

  const refreshSkills = useCallback(async () => {
    if (!workspaceId || !path || !isConnected) return;
    const token = Symbol();
    latestRequest.current = token;
    debug.current?.({
      id: `${Date.now()}-client-skills-list`,
      timestamp: Date.now(),
      source: "client",
      label: "skills/list",
      payload: { workspaceId },
    });
    try {
      const response = await getSkillsList(workspaceId);
      if (token !== latestRequest.current) return;
      if (response.error) throw new Error(response.error.message ?? "Skills query failed");
      debug.current?.({
        id: `${Date.now()}-server-skills-list`,
        timestamp: Date.now(),
        source: "server",
        label: "skills/list response",
        payload: response,
      });
      const payload = response.result ?? response;
      const bucket = Array.isArray(payload.data)
        ? payload.data.find(
            (entry: { cwd?: string }) =>
              typeof entry?.cwd === "string" &&
              normalizeRootPath(entry.cwd) === normalizeRootPath(path),
          )
        : payload;
      if (bucket?.errors?.length) {
        debug.current?.({
          id: `${Date.now()}-skills-scan-error`,
          timestamp: Date.now(),
          source: "error",
          label: "skills/list scan errors",
          payload: bucket.errors,
        });
      }
      const rawSkills: Partial<SkillOption>[] = Array.isArray(bucket?.skills) ? bucket.skills : [];
      const skills = rawSkills
        .filter((item) => item?.name)
        .map((item) => ({
          name: String(item.name),
          path: String(item.path ?? ""),
          description: item.description ? String(item.description) : undefined,
        }));
      setSnapshot({ key, skills });
    } catch (error) {
      if (token !== latestRequest.current) return;
      setSnapshot(null);
      debug.current?.({
        id: `${Date.now()}-client-skills-list-error`,
        timestamp: Date.now(),
        source: "error",
        label: "skills/list error",
        payload: error instanceof Error ? error.message : String(error),
      });
    }
  }, [isConnected, key, path, workspaceId]);

  useEffect(() => {
    setSnapshot(null);
    void refreshSkills();
    return () => {
      latestRequest.current = null;
    };
  }, [refreshSkills]);

  useEffect(() => {
    if (!workspaceId || !isConnected) {
      return;
    }

    return subscribeAppServerEvents((event) => {
      if (event.workspace_id && event.workspace_id !== workspaceId) {
        return;
      }
      if (!isSkillsUpdateAvailableEvent(event)) {
        return;
      }

      debug.current?.({
        id: `${Date.now()}-server-skills-update-available`,
        timestamp: Date.now(),
        source: "server",
        label: "skills/update available",
        payload: event,
      });
      void refreshSkills();
    });
  }, [isConnected, refreshSkills, workspaceId]);

  const skillOptions = useMemo(
    () => (isConnected && snapshot?.key === key ? snapshot.skills : []),
    [isConnected, key, snapshot],
  );

  return {
    skills: skillOptions,
    refreshSkills,
  };
}
