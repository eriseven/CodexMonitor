import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import * as Sentry from "@sentry/react";
import type {
  CollabAgentRef,
  CustomPromptOption,
  DebugEntry,
  ServiceTier,
  ThreadListSortKey,
  WorkspaceInfo,
} from "@/types";
import { CHAT_SCROLLBACK_DEFAULT } from "@utils/chatScrollback";
import { useAppServerEvents } from "@app/hooks/useAppServerEvents";
import { initialState, threadReducer } from "./useThreadsReducer";
import { useThreadStorage } from "./useThreadStorage";
import { useThreadLinking } from "./useThreadLinking";
import { useThreadEventHandlers } from "./useThreadEventHandlers";
import { pushErrorToast } from "@services/toasts";
import type { RuntimeNotification } from "@utils/appServerEvents";
import { historyKey, threadDataKey } from "./threadHistory";
import { useThreadActions } from "./useThreadActions";
import { useThreadMessaging } from "./useThreadMessaging";
import { createServerRequests } from "./serverRequests";
import { useThreadApprovals } from "./useThreadApprovals";
import { useThreadAccountInfo } from "./useThreadAccountInfo";
import { useThreadRateLimits } from "./useThreadRateLimits";
import { useThreadSelectors } from "./useThreadSelectors";
import { useThreadStatus } from "./useThreadStatus";
import { useThreadUserInput } from "./useThreadUserInput";
import { useThreadTitleAutogeneration } from "./useThreadTitleAutogeneration";
import { useDetachedReviewTracking } from "./useDetachedReviewTracking";
import {
  archiveThread as archiveThreadService,
  readThread as readThreadService,
  setThreadName as setThreadNameService,
} from "@services/tauri";
import {
  makeCustomNameKey,
  saveCustomName,
  saveThreadActivity,
} from "@threads/utils/threadStorage";
import { getParentThreadIdFromThread } from "@threads/utils/threadRpc";
import {
  buildThreadSummaryFromThread,
  extractThreadFromResponse,
} from "@threads/utils/threadSummary";
import { getSubagentDescendantThreadIds } from "@threads/utils/subagentTree";

type UseThreadsOptions = {
  activeWorkspace: WorkspaceInfo | null;
  workspaces?: WorkspaceInfo[];
  onWorkspaceConnected: (id: string) => void;
  onDebug?: (entry: DebugEntry) => void;
  ensureWorkspaceRuntimeCodexArgs?: (
    workspaceId: string,
    threadId: string | null,
  ) => Promise<void>;
  model?: string | null;
  effort?: string | null;
  serviceTier?: ServiceTier | null | undefined;
  collaborationMode?: Record<string, unknown> | null;
  accessMode?: "read-only" | "current" | "full-access";
  onSelectServiceTier?: (tier: ServiceTier | null | undefined) => void;
  reviewDeliveryMode?: "inline" | "detached";
  steerEnabled?: boolean;
  threadTitleAutogenerationEnabled?: boolean;
  chatHistoryScrollbackItems?: number | null;
  customPrompts?: CustomPromptOption[];
  onMessageActivity?: () => void;
  threadSortKey?: ThreadListSortKey;
  onThreadCodexMetadataDetected?: (
    workspaceId: string,
    threadId: string,
    metadata: { modelId: string | null; effort: string | null },
  ) => void;
};

function buildWorkspaceThreadKey(workspaceId: string, threadId: string) {
  return `${workspaceId}:${threadId}`;
}

const CASCADE_ARCHIVE_SKIP_TTL_MS = 120_000;

export function useThreads({
  activeWorkspace,
  workspaces,
  onWorkspaceConnected,
  onDebug,
  ensureWorkspaceRuntimeCodexArgs,
  model,
  effort,
  serviceTier,
  collaborationMode,
  accessMode,
  onSelectServiceTier,
  reviewDeliveryMode = "inline",
  steerEnabled = false,
  threadTitleAutogenerationEnabled = false,
  chatHistoryScrollbackItems,
  customPrompts = [],
  onMessageActivity,
  threadSortKey = "updated_at",
  onThreadCodexMetadataDetected,
}: UseThreadsOptions) {
  const maxItemsPerThread =
    chatHistoryScrollbackItems === undefined
      ? CHAT_SCROLLBACK_DEFAULT
      : chatHistoryScrollbackItems;

  const [state, dispatch] = useReducer(
    threadReducer,
    maxItemsPerThread,
    (initialMaxItemsPerThread) => ({
      ...initialState,
      maxItemsPerThread: initialMaxItemsPerThread,
    }),
  );
  useEffect(() => {
    dispatch({ type: "setMaxItemsPerThread", maxItemsPerThread });
  }, [dispatch, maxItemsPerThread]);
  const dataKey = useCallback(
    (workspaceId: string, threadId: string) =>
      threadDataKey(state.itemWorkspaceByThread, workspaceId, threadId),
    [state.itemWorkspaceByThread],
  );

  const resetsRef = useRef(state.threadResets);
  const deferredReverts = useRef(new Set<string>());
  const isDeleted = useCallback(
    (workspaceId: string, threadId: string) =>
      Boolean(resetsRef.current[historyKey(workspaceId, threadId)]?.deleted),
    [],
  );
  const isThreadCurrent = useCallback(
    (workspaceId: string, threadId: string) => {
      const key = historyKey(workspaceId, threadId);
      const reset = resetsRef.current[key];
      return !reset?.deleted && reset === state.threadResets[key];
    },
    [state.threadResets],
  );
  const loadedThreadsRef = useRef<Record<string, boolean>>({});
  const selection = useRef<{ workspaceId: string; threadId: string } | null>(null);
  const pendingInterruptsRef = useRef<Set<string>>(new Set());
  const planByThreadRef = useRef(state.planByThread);
  const itemsByThreadRef = useRef(state.itemsByThread);
  const threadsByWorkspaceRef = useRef(state.threadsByWorkspace);
  const activeTurnIdByThreadRef = useRef(state.activeTurnIdByThread);
  const subagentThreadByWorkspaceThreadRef = useRef<Record<string, true>>({});
  const threadParentByIdRef = useRef(state.threadParentById);
  const cascadeArchiveSkipRef = useRef<Record<string, number>>({});
  const subagentHydrationInFlightRef = useRef<Record<string, true>>({});
  planByThreadRef.current = state.planByThread;
  itemsByThreadRef.current = state.itemsByThread;
  threadsByWorkspaceRef.current = state.threadsByWorkspace;
  activeTurnIdByThreadRef.current = state.activeTurnIdByThread;
  threadParentByIdRef.current = state.threadParentById;
  const rateLimitsByWorkspaceRef = useRef(state.rateLimitsByWorkspace);
  rateLimitsByWorkspaceRef.current = state.rateLimitsByWorkspace;
  const [requests] = useState(() => createServerRequests(dispatch));
  const { approvalAllowlistRef, handleApprovalDecision, handleApprovalRemember } =
    useThreadApprovals({ requests, onDebug });
  const { handleUserInputSubmit } = useThreadUserInput({ dispatch, requests });
  const {
    customNamesRef,
    threadActivityRef,
    pinnedThreadsVersion,
    getCustomName,
    recordThreadActivity,
    pinThread,
    unpinThread,
    isThreadPinned,
    getPinTimestamp,
  } = useThreadStorage();

  const activeWorkspaceId = activeWorkspace?.id ?? null;
  const { activeThreadId, activeItems } = useThreadSelectors({
    activeWorkspaceId,
    activeThreadIdByWorkspace: state.activeThreadIdByWorkspace,
    itemWorkspaceByThread: state.itemWorkspaceByThread,
    itemsByThread: state.itemsByThread,
    threadsByWorkspace: state.threadsByWorkspace,
  });

  // Expose the existing thread-id API to the composer and sidebar even when
  // two workspaces serve the same thread id.
  const scoped = useMemo(() => {
    const ids = (state.threadsByWorkspace[activeWorkspaceId ?? ""] ?? []).map((t) => t.id);
    if (activeThreadId) ids.push(activeThreadId);
    const aliases = ids.filter(
      (id) => threadDataKey(state.itemWorkspaceByThread, activeWorkspaceId, id) !== id,
    );
    function project<T>(entries: Record<string, T>) {
      if (!aliases.length) return entries;
      const result = { ...entries };
      for (const id of aliases) {
        const key = historyKey(activeWorkspaceId!, id);
        if (key in entries) result[id] = entries[key];
        else delete result[id];
      }
      return result;
    }
    return {
      threadStatusById: project(state.threadStatusById),
      threadResumeLoadingById: project(state.threadResumeLoadingById),
      activeTurnIdByThread: project(state.activeTurnIdByThread),
      turnDiffByThread: project(state.turnDiffByThread),
      tokenUsageByThread: project(state.tokenUsageByThread),
      planByThread: project(state.planByThread),
      lastAgentMessageByThread: project(state.lastAgentMessageByThread),
    };
  }, [activeWorkspaceId, activeThreadId, state]);

  const getCurrentRateLimits = useCallback(
    (workspaceId: string) => rateLimitsByWorkspaceRef.current[workspaceId] ?? null,
    [],
  );

  const { refreshAccountRateLimits } = useThreadRateLimits({
    activeWorkspaceId,
    activeWorkspaceConnected: activeWorkspace?.connected,
    getCurrentRateLimits,
    dispatch,
    onDebug,
  });
  const { refreshAccountInfo } = useThreadAccountInfo({
    activeWorkspaceId,
    activeWorkspaceConnected: activeWorkspace?.connected,
    dispatch,
    onDebug,
  });

  const { markProcessing, markReviewing, setActiveTurnId } = useThreadStatus({
    dispatch,
  });

  const pushThreadErrorMessage = useCallback(
    (threadId: string, message: string) => {
      dispatch({
        type: "addAssistantMessage",
        threadId,
        text: message,
      });
      const activeKey =
        activeWorkspaceId && activeThreadId && dataKey(activeWorkspaceId, activeThreadId);
      if (threadId !== activeKey) {
        dispatch({ type: "markUnread", threadId, hasUnread: true });
      }
    },
    [activeThreadId, activeWorkspaceId, dataKey, dispatch],
  );

  const safeMessageActivity = useCallback(() => {
    try {
      void onMessageActivity?.();
    } catch {
      // Ignore refresh errors to avoid breaking the UI.
    }
  }, [onMessageActivity]);

  const renameThread = useCallback(
    (workspaceId: string, threadId: string, newName: string) => {
      saveCustomName(workspaceId, threadId, newName);
      const key = makeCustomNameKey(workspaceId, threadId);
      customNamesRef.current[key] = newName;
      dispatch({ type: "setThreadName", workspaceId, threadId, name: newName });
      void Promise.resolve(
        setThreadNameService(workspaceId, threadId, newName),
      ).catch((error) => {
        onDebug?.({
          id: `${Date.now()}-client-thread-rename-error`,
          timestamp: Date.now(),
          source: "error",
          label: "thread/name/set error",
          payload: error instanceof Error ? error.message : String(error),
        });
      });
    },
    [customNamesRef, dispatch, onDebug],
  );

  const onSubagentThreadDetected = useCallback(
    (workspaceId: string, threadId: string) => {
      if (!workspaceId || !threadId) {
        return;
      }
      subagentThreadByWorkspaceThreadRef.current[
        buildWorkspaceThreadKey(workspaceId, threadId)
      ] = true;
    },
    [],
  );

  const isSubagentThread = useCallback(
    (workspaceId: string, threadId: string) =>
      Boolean(
        subagentThreadByWorkspaceThreadRef.current[
          buildWorkspaceThreadKey(workspaceId, threadId)
        ],
      ),
    [],
  );

  const { applyCollabThreadLinks, applyCollabThreadLinksFromThread, updateThreadParent } =
    useThreadLinking({
      dispatch,
      threadParentById: state.threadParentById,
      onSubagentThreadDetected,
    });

  const {
    startThreadForWorkspace: startThreadForWorkspaceInternal,
    forkThreadForWorkspace,
    resumeThreadForWorkspace,
    refreshThread,
    loadOlderHistory,
    invalidateHistory: resetHistory,
    cancelHistory,
    resetWorkspaceThreads,
    listThreadsForWorkspaces,
    listThreadsForWorkspace,
    loadOlderThreadsForWorkspace,
    archiveThread,
  } = useThreadActions({
    resetsRef,
    dispatch,
    itemWorkspaceByThread: state.itemWorkspaceByThread,
    historyByThread: state.historyByThread,
    threadsByWorkspace: state.threadsByWorkspace,
    activeThreadIdByWorkspace: state.activeThreadIdByWorkspace,
    activeTurnIdByThread: state.activeTurnIdByThread,
    threadParentById: state.threadParentById,
    threadListCursorByWorkspace: state.threadListCursorByWorkspace,
    threadStatusById: state.threadStatusById,
    threadSortKey,
    onDebug,
    getCustomName,
    threadActivityRef,
    loadedThreadsRef,
    applyCollabThreadLinksFromThread,
    updateThreadParent,
    onSubagentThreadDetected,
    onThreadCodexMetadataDetected,
  });

  const invalidateHistory = useCallback(
    (workspaceId?: string, threadId?: string, retry = false) => {
      const current = selection.current;
      if (
        current &&
        (!workspaceId || current.workspaceId === workspaceId) &&
        (!threadId || current.threadId === threadId)
      ) {
        selection.current = null;
      }
      resetHistory(workspaceId, threadId, retry ? "retry" : undefined);
    },
    [resetHistory],
  );

  // Unscoped warnings may arrive from several workspaces on one connection.
  const connected = useRef(new Set<string>());
  const disconnected = useRef(new Set<string>());
  const warnings = useRef(new Map<string, number>());
  const clearConnection = useCallback(
    (workspaceId?: string) => {
      if (workspaceId) disconnected.current.add(workspaceId);
      else for (const id of connected.current) disconnected.current.add(id);
      warnings.current.clear();
      dispatch({ type: "clearRuntime", workspaceId });
    },
    [dispatch],
  );
  const handleRuntimeNotification = useCallback(
    (workspaceId: string, event: RuntimeNotification) => {
      if (disconnected.current.has(workspaceId)) return;
      const { threadId } = event;
      if ("settings" in event) {
        dispatch({
          type: "runtimeSettings",
          workspaceId,
          threadId: event.threadId,
          settings: event.settings,
        });
      } else if (threadId) {
        dispatch({
          type: "threadNotice",
          workspaceId,
          threadId,
          notice: event.title + ": " + event.message,
        });
      } else {
        const key = JSON.stringify([event.title, event.message]);
        const seen = warnings.current;
        const now = Date.now();
        if ((seen.get(key) ?? -Infinity) > now - 10000) return;
        seen.delete(key);
        seen.set(key, now);
        if (seen.size > 64) seen.delete(seen.keys().next().value!);
        pushErrorToast({ title: event.title, message: event.message });
      }
    },
    [dispatch],
  );

  useEffect(() => {
    const next = new Set(
      (workspaces ?? (activeWorkspace ? [activeWorkspace] : []))
        .filter((workspace) => workspace.connected)
        .map((workspace) => workspace.id),
    );
    for (const id of connected.current) {
      if (!next.has(id) && (workspaces || activeWorkspace?.id === id)) {
        requests.clear(id);
        clearConnection(id);
        invalidateHistory(id, undefined, true);
      }
    }
    for (const id of next) {
      if (!connected.current.has(id)) disconnected.current.delete(id);
    }
    connected.current = next;
  }, [activeWorkspace, clearConnection, invalidateHistory, requests, workspaces]);

  const setThreadLoaded = useCallback(
    (workspaceId: string, threadId: string, isLoaded: boolean) => {
      if (!isLoaded) invalidateHistory(workspaceId, threadId, true);
    },
    [invalidateHistory],
  );

  useEffect(() => {
    if (!activeWorkspaceId || !activeThreadId) return;
    return () => {
      if (
        selection.current?.workspaceId === activeWorkspaceId &&
        selection.current.threadId === activeThreadId
      ) {
        selection.current = null;
      }
      cancelHistory(activeWorkspaceId, activeThreadId);
    };
  }, [activeWorkspaceId, activeThreadId, cancelHistory]);

  const handleWorkspaceConnected = useCallback(
    (workspaceId: string) => {
      disconnected.current.delete(workspaceId);
      onWorkspaceConnected(workspaceId);
      void refreshAccountRateLimits(workspaceId);
      void refreshAccountInfo(workspaceId);
    },
    [onWorkspaceConnected, refreshAccountRateLimits, refreshAccountInfo],
  );

  const handleAccountUpdated = useCallback(
    (workspaceId: string) => {
      void refreshAccountRateLimits(workspaceId);
      void refreshAccountInfo(workspaceId);
    },
    [refreshAccountRateLimits, refreshAccountInfo],
  );

  const isThreadHidden = useCallback(
    (workspaceId: string, threadId: string) =>
      Boolean(state.hiddenThreadIdsByWorkspace[workspaceId]?.[threadId]),
    [state.hiddenThreadIdsByWorkspace],
  );

  const getActiveTurnId = useCallback(
    (threadId: string) => activeTurnIdByThreadRef.current[threadId] ?? null,
    [],
  );

  const { beginDetachedReview, handleReviewExited } =
    useDetachedReviewTracking({
      activeThreadId,
      dispatch,
      recordThreadActivity,
      safeMessageActivity,
      threadsByWorkspace: state.threadsByWorkspace,
      threadParentById: state.threadParentById,
      updateThreadParent,
    });

  const hydrateSubagentThreads = useCallback(
    async (workspaceId: string, receivers: CollabAgentRef[]) => {
      if (!workspaceId || receivers.length === 0) {
        return;
      }
      const uniqueThreadIds = Array.from(
        new Set(
          receivers
            .map((receiver) => receiver.threadId.trim())
            .filter((threadId) => threadId.length > 0),
        ),
      );
      if (uniqueThreadIds.length === 0) {
        return;
      }

      await Promise.all(
        uniqueThreadIds.map(async (threadId) => {
          const key = buildWorkspaceThreadKey(workspaceId, threadId);
          if (subagentHydrationInFlightRef.current[key]) {
            return;
          }
          const existingThread = threadsByWorkspaceRef.current[workspaceId]?.find(
            (thread) => thread.id === threadId,
          );
          if (existingThread?.subagentNickname && existingThread.subagentRole) {
            return;
          }

          subagentHydrationInFlightRef.current[key] = true;
          try {
            const response = await readThreadService(workspaceId, threadId);
            if (isDeleted(workspaceId, threadId)) return;
            const thread = extractThreadFromResponse(response);
            if (!thread) {
              return;
            }
            const fallbackIndex =
              threadsByWorkspaceRef.current[workspaceId]?.length ?? 0;
            const summary = buildThreadSummaryFromThread({
              workspaceId,
              thread,
              fallbackIndex,
              getCustomName,
            });
            if (!summary) {
              return;
            }

            dispatch({ type: "ensureThread", workspaceId, threadId: summary.id });
            const preview = String(thread.preview ?? "").trim();
            const customName = getCustomName(workspaceId, summary.id);
            if (preview || customName) {
              dispatch({
                type: "setThreadName",
                workspaceId,
                threadId: summary.id,
                name: summary.name,
              });
            }
            dispatch({
              type: "mergeThreadSummary",
              workspaceId,
              threadId: summary.id,
              patch: {
                ...(summary.isSubagent ? { isSubagent: true } : {}),
                ...(summary.subagentNickname
                  ? { subagentNickname: summary.subagentNickname }
                  : {}),
                ...(summary.subagentRole ? { subagentRole: summary.subagentRole } : {}),
                ...(summary.createdAt !== undefined ? { createdAt: summary.createdAt } : {}),
              },
            });
            if (summary.updatedAt > 0) {
              dispatch({
                type: "setThreadTimestamp",
                workspaceId,
                threadId: summary.id,
                timestamp: summary.updatedAt,
              });
            }
            const parentThreadId = getParentThreadIdFromThread(thread);
            if (parentThreadId) {
              updateThreadParent(parentThreadId, [summary.id]);
            }
            if (summary.isSubagent) {
              onSubagentThreadDetected(workspaceId, summary.id);
            }
          } catch (error) {
            onDebug?.({
              id: `${Date.now()}-client-thread-read-error`,
              timestamp: Date.now(),
              source: "error",
              label: "thread/read error",
              payload: {
                workspaceId,
                threadId,
                error: error instanceof Error ? error.message : String(error),
              },
            });
          } finally {
            delete subagentHydrationInFlightRef.current[key];
          }
        }),
      );
    },
    [
      dispatch,
      getCustomName,
      isDeleted,
      onDebug,
      onSubagentThreadDetected,
      updateThreadParent,
    ],
  );

  const { onUserMessageCreated } = useThreadTitleAutogeneration({
    enabled: threadTitleAutogenerationEnabled,
    itemsByThreadRef,
    threadsByWorkspaceRef,
    getCustomName,
    renameThread,
    onDebug,
  });

  const threadHandlers = useThreadEventHandlers({
    dataKey,
    requests,
    activeThreadId,
    dispatch,
    getItemsForThread: (threadId) => itemsByThreadRef.current[threadId] ?? [],
    planByThreadRef,
    getCurrentRateLimits,
    getCustomName,
    isThreadHidden,
    setThreadLoaded,
    markProcessing,
    markReviewing,
    setActiveTurnId,
    getActiveTurnId,
    safeMessageActivity,
    recordThreadActivity,
    onUserMessageCreated,
    pushThreadErrorMessage,
    onDebug,
    onWorkspaceConnected: handleWorkspaceConnected,
    applyCollabThreadLinks,
    hydrateSubagentThreads,
    onReviewExited: handleReviewExited,
    approvalAllowlistRef,
    pendingInterruptsRef,
  });

  const handleAccountLoginCompleted = useCallback(
    (workspaceId: string) => {
      handleAccountUpdated(workspaceId);
    },
    [handleAccountUpdated],
  );

  const handleThreadStarted = useCallback(
    (workspaceId: string, thread: Record<string, unknown>) => {
      threadHandlers.onThreadStarted(workspaceId, thread);
      const threadId = String(thread.id ?? "").trim();
      if (!threadId) {
        return;
      }
      const parentThreadId = getParentThreadIdFromThread(thread);
      if (!parentThreadId) {
        return;
      }
      updateThreadParent(parentThreadId, [threadId]);
      onSubagentThreadDetected(workspaceId, threadId);
    },
    [onSubagentThreadDetected, threadHandlers, updateThreadParent],
  );

  const handleThreadArchived = useCallback(
    (workspaceId: string, threadId: string) => {
      if (!workspaceId || !threadId) {
        return;
      }
      invalidateHistory(workspaceId, threadId);
      threadHandlers.onThreadArchived?.(workspaceId, threadId);
      unpinThread(workspaceId, threadId);

      const skipKey = buildWorkspaceThreadKey(workspaceId, threadId);
      const skipAt = cascadeArchiveSkipRef.current[skipKey] ?? null;
      if (skipAt !== null) {
        delete cascadeArchiveSkipRef.current[skipKey];
        if (
          skipAt > 0 &&
          Date.now() - skipAt >= 0 &&
          Date.now() - skipAt < CASCADE_ARCHIVE_SKIP_TTL_MS
        ) {
          return;
        }
      }

      const descendants = getSubagentDescendantThreadIds({
        rootThreadId: threadId,
        threadParentById: threadParentByIdRef.current,
        isSubagentThread: (candidateId) =>
          isSubagentThread(workspaceId, candidateId),
      });
      if (descendants.length === 0) {
        return;
      }

      onDebug?.({
        id: `${Date.now()}-client-thread-archive-cascade`,
        timestamp: Date.now(),
        source: "client",
        label: "thread/archive cascade",
        payload: { workspaceId, rootThreadId: threadId, descendantCount: descendants.length },
      });

      const now = Date.now();
      Object.entries(cascadeArchiveSkipRef.current).forEach(([key, timestamp]) => {
        if (now - timestamp >= CASCADE_ARCHIVE_SKIP_TTL_MS) {
          delete cascadeArchiveSkipRef.current[key];
        }
      });

      void (async () => {
        for (const descendantId of descendants) {
          const descendantKey = buildWorkspaceThreadKey(workspaceId, descendantId);
          cascadeArchiveSkipRef.current[descendantKey] = Date.now();
          try {
            await archiveThreadService(workspaceId, descendantId);
          } catch (error) {
            delete cascadeArchiveSkipRef.current[descendantKey];
            onDebug?.({
              id: `${Date.now()}-client-thread-archive-cascade-error`,
              timestamp: Date.now(),
              source: "error",
              label: "thread/archive cascade error",
              payload: {
                workspaceId,
                rootThreadId: threadId,
                threadId: descendantId,
                error: error instanceof Error ? error.message : String(error),
              },
            });
          }
        }
      })();
    },
    [invalidateHistory, isSubagentThread, onDebug, threadHandlers, unpinThread],
  );

  const handleThreadUnarchived = useCallback(
    (workspaceId: string, threadId: string) => {
      threadHandlers.onThreadUnarchived?.(workspaceId, threadId);
    },
    [threadHandlers],
  );

  const onThreadReset = useCallback(
    (workspaceId: string, threadId: string, deleted: boolean) => {
      const scope = historyKey(workspaceId, threadId);
      const previous = resetsRef.current[scope];
      if (previous?.deleted) return;
      const resets = {
        ...resetsRef.current,
        [scope]: { generation: (previous?.generation ?? 0) + 1, deleted },
      };
      // Synchronous barrier for callbacks and requests arriving in the same React batch.
      resetsRef.current = resets;
      invalidateHistory(workspaceId, threadId);
      requests.clear(workspaceId, threadId);
      threadHandlers.forgetTurn(dataKey(workspaceId, threadId));
      dispatch({ type: "resetThread", workspaceId, threadId, resets });
      if (deleted) {
        deferredReverts.current.delete(scope);
        unpinThread(workspaceId, threadId);
        const key = buildWorkspaceThreadKey(workspaceId, threadId);
        delete subagentThreadByWorkspaceThreadRef.current[key];
        delete subagentHydrationInFlightRef.current[key];
        delete cascadeArchiveSkipRef.current[key];
        const activity = threadActivityRef.current[workspaceId];
        if (activity && threadId in activity) {
          delete activity[threadId];
          saveThreadActivity(threadActivityRef.current);
        }
      } else if (workspaceId === activeWorkspaceId && threadId === activeThreadId) {
        void refreshThread(workspaceId, threadId);
      } else {
        deferredReverts.current.add(scope);
      }
    },
    [
      activeThreadId,
      activeWorkspaceId,
      dataKey,
      invalidateHistory,
      refreshThread,
      requests,
      threadActivityRef,
      threadHandlers,
      unpinThread,
    ],
  );

  // Switching workspaces can reveal the selected thread without an explicit selection.
  useEffect(() => {
    if (!activeWorkspaceId || !activeThreadId || !activeWorkspace?.connected) return;
    if (deferredReverts.current.delete(historyKey(activeWorkspaceId, activeThreadId))) {
      void resumeThreadForWorkspace(activeWorkspaceId, activeThreadId);
    }
  }, [
    activeWorkspace?.connected,
    activeWorkspaceId,
    activeThreadId,
    resumeThreadForWorkspace,
  ]);

  const handlers = useMemo(
    () => ({
      ...threadHandlers,
      isDeleted,
      onThreadReset,
      onRuntimeNotification: handleRuntimeNotification,
      onRequestsInvalidated: (workspaceId?: string, threadId?: string, turnId?: string) => {
        requests.clear(workspaceId, threadId, turnId);
        if (!threadId) {
          clearConnection(workspaceId);
          invalidateHistory(workspaceId, undefined, true);
        }
      },
      onBackgroundThreadAction: (workspaceId: string, threadId: string, action: string) => {
        if (action === "hide") invalidateHistory(workspaceId, threadId);
        threadHandlers.onBackgroundThreadAction(workspaceId, threadId, action);
      },
      onThreadStarted: handleThreadStarted,
      onThreadArchived: handleThreadArchived,
      onThreadUnarchived: handleThreadUnarchived,
      onAccountUpdated: handleAccountUpdated,
      onAccountLoginCompleted: handleAccountLoginCompleted,
    }),
    [
      threadHandlers,
      isDeleted,
      onThreadReset,
      handleRuntimeNotification,
      clearConnection,
      requests,
      invalidateHistory,
      handleThreadStarted,
      handleThreadArchived,
      handleThreadUnarchived,
      handleAccountUpdated,
      handleAccountLoginCompleted,
    ],
  );

  useAppServerEvents(handlers);

  const ensureWorkspaceRuntimeCodexArgsBestEffort = useCallback(
    async (workspaceId: string, threadId: string | null, phase: string) => {
      if (!ensureWorkspaceRuntimeCodexArgs) {
        return;
      }
      try {
        await ensureWorkspaceRuntimeCodexArgs(workspaceId, threadId);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        onDebug?.({
          id: `${Date.now()}-client-thread-runtime-codex-args-sync-error`,
          timestamp: Date.now(),
          source: "error",
          label: "thread/runtime-codex-args sync error",
          payload: `${phase}: ${detail}`,
        });
      }
    },
    [ensureWorkspaceRuntimeCodexArgs, onDebug],
  );

  const getWorkspaceThreadIds = useCallback(
    (workspaceId: string, includeThreadId?: string) => {
      const visibleThreadIds = (state.threadsByWorkspace[workspaceId] ?? [])
        .map((thread) => String(thread.id ?? "").trim())
        .filter((threadId) => threadId.length > 0);
      const hiddenThreadIds = Object.keys(
        state.hiddenThreadIdsByWorkspace[workspaceId] ?? {},
      );
      const activeThreadIdForWorkspace =
        state.activeThreadIdByWorkspace[workspaceId] ?? null;
      const threadIds = new Set([...visibleThreadIds, ...hiddenThreadIds]);
      if (activeThreadIdForWorkspace) {
        threadIds.add(activeThreadIdForWorkspace);
      }
      if (includeThreadId) {
        threadIds.add(includeThreadId);
      }
      return Array.from(threadIds);
    },
    [
      state.activeThreadIdByWorkspace,
      state.hiddenThreadIdsByWorkspace,
      state.threadsByWorkspace,
    ],
  );

  const hasProcessingThreadInWorkspace = useCallback(
    (workspaceId: string, excludedThreadId?: string) =>
      getWorkspaceThreadIds(workspaceId, excludedThreadId).some(
        (candidateThreadId) =>
          candidateThreadId !== excludedThreadId &&
          Boolean(
            state.threadStatusById[dataKey(workspaceId, candidateThreadId)]?.isProcessing,
          ),
      ),
    [dataKey, getWorkspaceThreadIds, state.threadStatusById],
  );

  const shouldPreflightRuntimeCodexArgsForSend = useCallback(
    (workspaceId: string, threadId: string) =>
      !hasProcessingThreadInWorkspace(workspaceId, threadId),
    [hasProcessingThreadInWorkspace],
  );

  const startThreadForWorkspace = useCallback(
    async (workspaceId: string, options?: { activate?: boolean }) => {
      await ensureWorkspaceRuntimeCodexArgsBestEffort(workspaceId, null, "start");
      return startThreadForWorkspaceInternal(workspaceId, options);
    },
    [ensureWorkspaceRuntimeCodexArgsBestEffort, startThreadForWorkspaceInternal],
  );

  const startThread = useCallback(async () => {
    if (!activeWorkspaceId) {
      return null;
    }
    return startThreadForWorkspace(activeWorkspaceId);
  }, [activeWorkspaceId, startThreadForWorkspace]);

  const ensureThreadForActiveWorkspace = useCallback(async () => {
    if (!activeWorkspace) {
      return null;
    }
    let threadId = activeThreadId;
    if (!threadId) {
      threadId = await startThreadForWorkspace(activeWorkspace.id);
      if (!threadId) {
        return null;
      }
    } else if (!loadedThreadsRef.current[historyKey(activeWorkspace.id, threadId)]) {
      await ensureWorkspaceRuntimeCodexArgsBestEffort(
        activeWorkspace.id,
        threadId,
        "resume",
      );
      await resumeThreadForWorkspace(activeWorkspace.id, threadId);
    }
    return threadId;
  }, [
    activeWorkspace,
    activeThreadId,
    ensureWorkspaceRuntimeCodexArgsBestEffort,
    resumeThreadForWorkspace,
    startThreadForWorkspace,
  ]);

  const ensureThreadForWorkspace = useCallback(
    async (workspaceId: string) => {
      const currentActiveThreadId = state.activeThreadIdByWorkspace[workspaceId] ?? null;
      const shouldActivate = workspaceId === activeWorkspaceId;
      let threadId = currentActiveThreadId;
      if (!threadId) {
        threadId = await startThreadForWorkspace(workspaceId, {
          activate: shouldActivate,
        });
        if (!threadId) {
          return null;
        }
      } else if (!loadedThreadsRef.current[historyKey(workspaceId, threadId)]) {
        await ensureWorkspaceRuntimeCodexArgsBestEffort(workspaceId, threadId, "resume");
        await resumeThreadForWorkspace(workspaceId, threadId);
      }
      if (shouldActivate && currentActiveThreadId !== threadId) {
        dispatch({ type: "setActiveThreadId", workspaceId, threadId });
      }
      return threadId;
    },
    [
      activeWorkspaceId,
      dispatch,
      ensureWorkspaceRuntimeCodexArgsBestEffort,
      loadedThreadsRef,
      resumeThreadForWorkspace,
      startThreadForWorkspace,
      state.activeThreadIdByWorkspace,
    ],
  );

  const {
    interruptTurn,
    sendUserMessage,
    sendUserMessageToThread,
    startFork,
    startReview,
    startUncommittedReview,
    startResume,
    startCompact,
    startApps,
    startMcp,
    startFast,
    startStatus,
    reviewPrompt,
    openReviewPrompt,
    closeReviewPrompt,
    showPresetStep,
    choosePreset,
    highlightedPresetIndex,
    setHighlightedPresetIndex,
    highlightedBranchIndex,
    setHighlightedBranchIndex,
    highlightedCommitIndex,
    setHighlightedCommitIndex,
    handleReviewPromptKeyDown,
    confirmBranch,
    selectBranch,
    selectBranchAtIndex,
    selectCommit,
    selectCommitAtIndex,
    confirmCommit,
    updateCustomInstructions,
    confirmCustom,
  } = useThreadMessaging({
    isThreadCurrent,
    dataKey,
    activeWorkspace,
    activeThreadId,
    accessMode,
    model,
    effort,
    serviceTier,
    collaborationMode,
    onSelectServiceTier,
    reviewDeliveryMode,
    steerEnabled,
    customPrompts,
    ensureWorkspaceRuntimeCodexArgs,
    shouldPreflightRuntimeCodexArgsForSend,
    threadStatusById: state.threadStatusById,
    activeTurnIdByThread: state.activeTurnIdByThread,
    rateLimitsByWorkspace: state.rateLimitsByWorkspace,
    pendingInterruptsRef,
    dispatch,
    getCustomName,
    markProcessing,
    markReviewing,
    setActiveTurnId,
    recordThreadActivity,
    safeMessageActivity,
    onDebug,
    pushThreadErrorMessage,
    ensureThreadForActiveWorkspace,
    ensureThreadForWorkspace,
    refreshThread,
    forkThreadForWorkspace,
    updateThreadParent,
    startThreadForWorkspace,
    beginDetachedReview,
    renameThread,
  });

  const hasLocalThreadSnapshot = useCallback(
    (threadId: string | null) =>
      Boolean(
        activeWorkspaceId &&
        threadId &&
        ((selection.current?.workspaceId === activeWorkspaceId &&
          selection.current.threadId === threadId) ||
          loadedThreadsRef.current[historyKey(activeWorkspaceId, threadId)] ||
          state.historyByThread[dataKey(activeWorkspaceId, threadId)]?.loading === "initial" ||
          (itemsByThreadRef.current[dataKey(activeWorkspaceId, threadId)]?.length ?? 0) > 0),
      ),
    [activeWorkspaceId, dataKey, state.historyByThread],
  );

  const setActiveThreadId = useCallback(
    (threadId: string | null, workspaceId?: string) => {
      const targetId = workspaceId ?? activeWorkspaceId;
      if (!targetId || (threadId && isDeleted(targetId, threadId))) {
        return;
      }
      const currentThreadId = state.activeThreadIdByWorkspace[targetId] ?? null;
      const token = threadId ? { workspaceId: targetId, threadId } : null;
      selection.current = token;
      if (currentThreadId && currentThreadId !== threadId)
        cancelHistory(targetId, currentThreadId);
      dispatch({ type: "setActiveThreadId", workspaceId: targetId, threadId });
      if (threadId && currentThreadId !== threadId) {
        Sentry.metrics.count("thread_switched", 1, {
          attributes: {
            workspace_id: targetId,
            thread_id: threadId,
            reason: "select",
          },
        });
      }
      if (threadId) {
        void (async () => {
          const key = historyKey(targetId, threadId);
          deferredReverts.current.delete(key);
          if (loadedThreadsRef.current[key]) {
            selection.current = null;
            return;
          }
          // A live event can precede selection. Fetch its persisted pages without
          // reconfiguring a running workspace or re-attaching the live thread.
          if (
            loadedThreadsRef.current[key] === undefined &&
            !state.historyByThread[dataKey(targetId, threadId)] &&
            itemsByThreadRef.current[dataKey(targetId, threadId)]?.length
          ) {
            selection.current = null;
            await resumeThreadForWorkspace(targetId, threadId, false, {
              thread: { id: threadId },
            });
            return;
          }
          const hasActiveTurnInWorkspace = hasProcessingThreadInWorkspace(targetId);
          if (!hasActiveTurnInWorkspace) {
            await ensureWorkspaceRuntimeCodexArgsBestEffort(targetId, threadId, "resume");
          }
          if (selection.current === token) {
            selection.current = null;
            await resumeThreadForWorkspace(targetId, threadId);
          }
        })();
      }
    },
    [
      activeWorkspaceId,
      ensureWorkspaceRuntimeCodexArgsBestEffort,
      cancelHistory,
      isDeleted,
      dataKey,
      state.historyByThread,
      hasProcessingThreadInWorkspace,
      loadedThreadsRef,
      resumeThreadForWorkspace,
      state.activeThreadIdByWorkspace,
    ],
  );

  const removeThread = useCallback(
    (workspaceId: string, threadId: string) => {
      invalidateHistory(workspaceId, threadId);
      unpinThread(workspaceId, threadId);
      dispatch({ type: "removeThread", workspaceId, threadId });
      void archiveThread(workspaceId, threadId);
    },
    [archiveThread, invalidateHistory, unpinThread],
  );

  const history =
    activeThreadId && activeWorkspaceId
      ? state.historyByThread[dataKey(activeWorkspaceId, activeThreadId)]
      : undefined;
  const loadOlderMessages = useCallback(() => {
    if (activeWorkspaceId && activeThreadId)
      return loadOlderHistory(activeWorkspaceId, activeThreadId);
  }, [activeThreadId, activeWorkspaceId, loadOlderHistory]);

  const runtime =
    activeWorkspaceId && activeThreadId
      ? state.runtimeByThread[historyKey(activeWorkspaceId, activeThreadId)]
      : undefined;
  return {
    ...scoped,
    threadResets: state.threadResets,
    activeRuntimeSettings: runtime?.settings,
    activeNotices: runtime?.notices ?? [],
    activeHistory: history?.workspaceId === activeWorkspaceId ? history : undefined,
    loadOlderMessages,
    activeThreadId,
    setActiveThreadId,
    hasLocalThreadSnapshot,
    activeItems,
    approvals: state.approvals,
    userInputRequests: state.userInputRequests,
    threadsByWorkspace: state.threadsByWorkspace,
    threadParentById: state.threadParentById,
    isSubagentThread,
    threadListLoadingByWorkspace: state.threadListLoadingByWorkspace,
    threadListPagingByWorkspace: state.threadListPagingByWorkspace,
    threadListCursorByWorkspace: state.threadListCursorByWorkspace,
    rateLimitsByWorkspace: state.rateLimitsByWorkspace,
    accountByWorkspace: state.accountByWorkspace,
    pinnedThreadsVersion,
    refreshAccountRateLimits,
    refreshAccountInfo,
    interruptTurn,
    removeThread,
    pinThread,
    unpinThread,
    isThreadPinned,
    getPinTimestamp,
    renameThread,
    startThread,
    startThreadForWorkspace,
    forkThreadForWorkspace,
    listThreadsForWorkspaces,
    listThreadsForWorkspace,
    refreshThread,
    resetWorkspaceThreads,
    loadOlderThreadsForWorkspace,
    sendUserMessage,
    sendUserMessageToThread,
    startFork,
    startReview,
    startUncommittedReview,
    startResume,
    startCompact,
    startApps,
    startMcp,
    startFast,
    startStatus,
    reviewPrompt,
    openReviewPrompt,
    closeReviewPrompt,
    showPresetStep,
    choosePreset,
    highlightedPresetIndex,
    setHighlightedPresetIndex,
    highlightedBranchIndex,
    setHighlightedBranchIndex,
    highlightedCommitIndex,
    setHighlightedCommitIndex,
    handleReviewPromptKeyDown,
    confirmBranch,
    selectBranch,
    selectBranchAtIndex,
    selectCommit,
    selectCommitAtIndex,
    confirmCommit,
    updateCustomInstructions,
    confirmCustom,
    handleApprovalDecision,
    handleApprovalRemember,
    handleUserInputSubmit,
  };
}
