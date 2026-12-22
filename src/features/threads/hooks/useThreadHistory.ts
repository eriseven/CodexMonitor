import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject } from "react";
import type { DebugEntry } from "@/types";
import { resumeThread } from "@services/tauri";
import { buildResumeHydrationPlan } from "@threads/utils/threadActionHelpers";
import { extractThreadFromResponse } from "@threads/utils/threadSummary";
import type { ThreadAction, ThreadState } from "./useThreadsReducer";
import { historyKey, historyResult, threadDataKey } from "./threadHistory";
import { readHistoryPage, readInitialHistory } from "./threadHistoryRequests";

type Metadata = Record<string, unknown>;
type Options = Pick<
  ThreadState,
  "itemWorkspaceByThread" | "historyByThread" | "threadStatusById" | "activeTurnIdByThread"
> & {
  resetsRef?: MutableRefObject<ThreadState["threadResets"]>;
  dispatch: Dispatch<ThreadAction>;
  loadedThreadsRef: MutableRefObject<Record<string, boolean>>;
  getCustomName: (workspaceId: string, threadId: string) => string | undefined;
  applyThreadMetadata: (
    workspaceId: string,
    threadId: string,
    thread: Metadata,
    options: { notifySubagent: boolean },
  ) => void;
  applyCollabThreadLinksFromThread: (
    workspaceId: string,
    threadId: string,
    thread: Metadata,
  ) => void;
  onDebug?: (entry: DebugEntry) => void;
};

type Flight = {
  workspaceId: string;
  threadId: string;
  generation: number;
  initial: boolean;
  promise: Promise<string | null>;
};

export function useThreadHistory(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const { dispatch, loadedThreadsRef } = options;
  const sequence = useRef(0);
  const pending = useRef(new Map<string, Flight>());
  const legacy = useRef(new Set<string>());

  useEffect(() => {
    const requests = pending.current;
    return () => requests.clear();
  }, []);

  const setLoading = useCallback(
    (workspaceId: string, threadId: string, isLoading: boolean) => {
      const key = threadDataKey(latest.current.itemWorkspaceByThread, workspaceId, threadId);
      dispatch({ type: "setThreadResumeLoading", threadId: key, isLoading });
    },
    [dispatch],
  );

  const invalidateHistory = useCallback(
    (workspaceId?: string, threadId?: string, recovery?: "retry" | "restart") => {
      // Each opening is registered before transport starts, including forks.
      const keys =
        workspaceId && threadId
          ? [historyKey(workspaceId, threadId)]
          : Object.keys(loadedThreadsRef.current);
      for (const key of keys) {
        const [ws, id] = JSON.parse(key) as [string, string];
        if ((workspaceId && workspaceId !== ws) || (threadId && threadId !== id)) continue;
        const job = pending.current.get(key);
        pending.current.delete(key);
        if (job?.initial) {
          setLoading(ws, id, false);
        }
        delete loadedThreadsRef.current[key];
        legacy.current.delete(key);
        dispatch({ type: "historyReset", workspaceId: ws, threadId: id, recovery });
      }
    },
    [dispatch, loadedThreadsRef, setLoading],
  );

  const cancelHistory = useCallback(
    (workspaceId: string, threadId: string) => {
      const key = historyKey(workspaceId, threadId);
      const job = pending.current.get(key);
      if (!job) return;
      pending.current.delete(key);
      if (job.initial) setLoading(workspaceId, threadId, false);
      dispatch({ type: "historyCancel", workspaceId, threadId, generation: job.generation });
    },
    [dispatch, setLoading],
  );

  const load = useCallback(
    (
      workspaceId: string,
      threadId: string,
      intent: "open" | "refresh" | "older",
      metadata?: Metadata,
    ): Promise<string | null> => {
      if (!threadId) return Promise.resolve(null);
      const key = historyKey(workspaceId, threadId);
      if (latest.current.resetsRef?.current[key]?.deleted) return Promise.resolve(null);
      const running = pending.current.get(key);
      if (running && intent !== "refresh") return running.promise;
      if (intent === "open" && loadedThreadsRef.current[key]) return Promise.resolve(threadId);
      const history =
        latest.current.historyByThread[
          threadDataKey(latest.current.itemWorkspaceByThread, workspaceId, threadId)
        ];
      const older = intent === "older";
      if (
        older &&
        (history?.workspaceId !== workspaceId ||
          !history.nextCursor ||
          history.limited ||
          !history.mode ||
          history.loading)
      )
        return Promise.resolve(null);

      const target = { workspaceId, threadId, generation: ++sequence.current };
      const valid = () => pending.current.get(key)?.generation === target.generation;
      const assertCurrent = () => {
        if (!valid()) throw new Error("Superseded history request");
      };
      dispatch({ type: "historyStart", ...target, load: older ? "older" : "initial" });
      if (!older) {
        loadedThreadsRef.current[key] = false;
        if (!running?.initial) setLoading(workspaceId, threadId, true);
      }
      const run = async () => {
        try {
          if (older && history.mode) {
            const page = await readHistoryPage(
              workspaceId,
              threadId,
              history.mode,
              history.nextCursor,
            );
            assertCurrent();
            latest.current.applyCollabThreadLinksFromThread(workspaceId, threadId, {
              turns: page.turns,
            });
            dispatch({ type: "historyPage", ...target, page });
          } else {
            const result = historyResult(
              metadata ?? (await resumeThread(workspaceId, threadId)),
            );
            assertCurrent();
            const thread = extractThreadFromResponse(result);
            if (!thread || thread.id !== threadId)
              throw new Error("Unexpected history thread");
            dispatch({ type: "ensureThread", workspaceId, threadId });
            const info = {
              ...thread,
              model: result.model ?? thread.model,
              reasoningEffort: result.reasoningEffort ?? thread.reasoningEffort,
            };
            latest.current.applyThreadMetadata(workspaceId, threadId, info, {
              notifySubagent: true,
            });
            const { page, headers } = await readInitialHistory(
              workspaceId,
              threadId,
              result,
              legacy.current.has(key) ? "legacy" : thread.historyMode,
              () => {
                assertCurrent();
                legacy.current.add(key);
              },
            );
            assertCurrent();
            const current = latest.current;
            const body = { ...thread, turns: page.turns };
            current.applyCollabThreadLinksFromThread(workspaceId, threadId, body);
            const dataId = threadDataKey(current.itemWorkspaceByThread, workspaceId, threadId);
            const plan = buildResumeHydrationPlan({
              thread: body,
              headers,
              items: page.items,
              workspaceId,
              threadId,
              localStatus: current.threadStatusById[dataId],
              localActiveTurnId: current.activeTurnIdByThread[dataId] ?? null,
              getCustomName: current.getCustomName,
            });
            dispatch({ type: "historyPage", ...target, page, plan });
            loadedThreadsRef.current[key] = true;
          }
          return threadId;
        } catch (error) {
          if (valid()) {
            dispatch({ type: "historyFailed", ...target });
            latest.current.onDebug?.({
              id: `${Date.now()}-thread-history-error`,
              timestamp: Date.now(),
              source: "error",
              label: older ? "Older history error" : "Thread history error",
              payload: error instanceof Error ? error.message : String(error),
            });
          }
          return null;
        } finally {
          if (valid()) {
            pending.current.delete(key);
            if (!older) setLoading(workspaceId, threadId, false);
          }
        }
      };
      // Install the generation before even a synchronous failure or fork response.
      const job: Flight = { ...target, initial: !older, promise: Promise.resolve(null) };
      pending.current.set(key, job);
      job.promise = run();
      return job.promise;
    },
    [dispatch, loadedThreadsRef, setLoading],
  );

  const resumeThreadForWorkspace = useCallback(
    (workspaceId: string, threadId: string, force = false, metadata?: Metadata) =>
      load(workspaceId, threadId, force ? "refresh" : "open", metadata),
    [load],
  );

  const refreshThread = useCallback(
    (workspaceId: string, threadId: string) => load(workspaceId, threadId, "refresh"),
    [load],
  );

  const loadOlderHistory = useCallback(
    (workspaceId: string, threadId: string) => {
      const history =
        latest.current.historyByThread[
          threadDataKey(latest.current.itemWorkspaceByThread, workspaceId, threadId)
        ];
      if (
        history?.workspaceId !== workspaceId ||
        pending.current.has(historyKey(workspaceId, threadId))
      )
        return;
      const restart = history.error === "initial" || history.restart;
      return load(workspaceId, threadId, restart ? "refresh" : "older");
    },
    [load],
  );

  return {
    resumeThreadForWorkspace,
    refreshThread,
    loadOlderHistory,
    invalidateHistory,
    cancelHistory,
  };
}
