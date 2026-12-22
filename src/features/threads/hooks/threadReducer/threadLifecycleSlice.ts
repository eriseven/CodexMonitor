import { historyKey, threadDataKey } from "../threadHistory";
import type { ThreadSummary } from "@/types";
import type { ThreadAction, ThreadState } from "../useThreadsReducer";
import { prefersUpdatedSort } from "./common";

type ThreadStatus = ThreadState["threadStatusById"][string];

function statusEquals(previous: ThreadStatus, nextStatus: ThreadStatus) {
  return (
    previous.isProcessing === nextStatus.isProcessing &&
    previous.hasUnread === nextStatus.hasUnread &&
    previous.isReviewing === nextStatus.isReviewing &&
    previous.processingStartedAt === nextStatus.processingStartedAt &&
    previous.lastDurationMs === nextStatus.lastDurationMs
  );
}

function without<T>(entries: Record<string, T>, key: string) {
  if (!(key in entries)) return entries;
  const next = { ...entries };
  delete next[key];
  return next;
}

// Invalidate in one render so a transient idle state cannot release the queue.
// Do not use archive/remove, which can select a different thread or cascade.
function resetThread(
  state: ThreadState,
  action: Extract<ThreadAction, { type: "resetThread" }>,
): ThreadState {
  const { workspaceId, threadId, resets } = action;
  const scope = historyKey(workspaceId, threadId);
  const key = threadDataKey(state.itemWorkspaceByThread, workspaceId, threadId);
  const next = {
    ...state,
    threadResets: resets,
    historyByThread: without(state.historyByThread, key),
    itemsByThread: without(state.itemsByThread, key),
    threadStatusById: without(state.threadStatusById, key),
    threadResumeLoadingById: without(state.threadResumeLoadingById, key),
    activeTurnIdByThread: without(state.activeTurnIdByThread, key),
    turnDiffByThread: without(state.turnDiffByThread, key),
    planByThread: without(state.planByThread, key),
    tokenUsageByThread: without(state.tokenUsageByThread, key),
    lastAgentMessageByThread: without(state.lastAgentMessageByThread, key),
    runtimeByThread: without(state.runtimeByThread, scope),
  };
  if (!resets[scope].deleted) return next;
  const threads = state.threadsByWorkspace[workspaceId] ?? [];
  const parents = without(state.threadParentById, key);
  const remaining = threads.filter((thread) => thread.id !== threadId);
  const threadParentById = { ...parents };
  for (const child of remaining) {
    const childKey = threadDataKey(state.itemWorkspaceByThread, workspaceId, child.id);
    if (threadParentById[childKey] === threadId) delete threadParentById[childKey];
  }
  return {
    ...next,
    threadParentById,
    threadsByWorkspace: { ...state.threadsByWorkspace, [workspaceId]: remaining },
    activeThreadIdByWorkspace:
      state.activeThreadIdByWorkspace[workspaceId] === threadId
        ? { ...state.activeThreadIdByWorkspace, [workspaceId]: null }
        : state.activeThreadIdByWorkspace,
  };
}

export function reduceThreadLifecycle(
  state: ThreadState,
  action: ThreadAction,
): ThreadState {
  switch (action.type) {
    case "resetThread":
      return resetThread(state, action);
    case "setActiveThreadId": {
      const key =
        action.threadId &&
        threadDataKey(state.itemWorkspaceByThread, action.workspaceId, action.threadId);
      return {
        ...state,
        activeThreadIdByWorkspace: {
          ...state.activeThreadIdByWorkspace,
          [action.workspaceId]: action.threadId,
        },
        threadStatusById: key
          ? {
              ...state.threadStatusById,
              [key]: {
                isProcessing: state.threadStatusById[key]?.isProcessing ?? false,
                hasUnread: false,
                isReviewing: state.threadStatusById[key]?.isReviewing ?? false,
                processingStartedAt: state.threadStatusById[key]?.processingStartedAt ?? null,
                lastDurationMs: state.threadStatusById[key]?.lastDurationMs ?? null,
              },
            }
          : state.threadStatusById,
      };
    }
    case "ensureThread": {
      const key = threadDataKey(
        state.itemWorkspaceByThread,
        action.workspaceId,
        action.threadId,
      );
      const hidden =
        state.hiddenThreadIdsByWorkspace[action.workspaceId]?.[action.threadId] ??
        false;
      if (hidden) {
        return state;
      }
      const list = state.threadsByWorkspace[action.workspaceId] ?? [];
      if (list.some((thread) => thread.id === action.threadId)) {
        return state;
      }
      const thread: ThreadSummary = {
        id: action.threadId,
        name: "New Agent",
        updatedAt: 0,
      };
      return {
        ...state,
        threadsByWorkspace: {
          ...state.threadsByWorkspace,
          [action.workspaceId]: [thread, ...list],
        },
        threadStatusById: {
          ...state.threadStatusById,
          [key]: {
            isProcessing: false,
            hasUnread: false,
            isReviewing: false,
            processingStartedAt: null,
            lastDurationMs: null,
          },
        },
        activeThreadIdByWorkspace: {
          ...state.activeThreadIdByWorkspace,
          [action.workspaceId]:
            state.activeThreadIdByWorkspace[action.workspaceId] ?? action.threadId,
        },
      };
    }
    case "hideThread": {
      const hiddenForWorkspace =
        state.hiddenThreadIdsByWorkspace[action.workspaceId] ?? {};
      if (hiddenForWorkspace[action.threadId]) {
        return state;
      }

      const nextHiddenForWorkspace = {
        ...hiddenForWorkspace,
        [action.threadId]: true as const,
      };

      const list = state.threadsByWorkspace[action.workspaceId] ?? [];
      const filtered = list.filter((thread) => thread.id !== action.threadId);
      const nextActive =
        state.activeThreadIdByWorkspace[action.workspaceId] === action.threadId
          ? filtered[0]?.id ?? null
          : state.activeThreadIdByWorkspace[action.workspaceId] ?? null;

      return {
        ...state,
        hiddenThreadIdsByWorkspace: {
          ...state.hiddenThreadIdsByWorkspace,
          [action.workspaceId]: nextHiddenForWorkspace,
        },
        threadsByWorkspace: {
          ...state.threadsByWorkspace,
          [action.workspaceId]: filtered,
        },
        activeThreadIdByWorkspace: {
          ...state.activeThreadIdByWorkspace,
          [action.workspaceId]: nextActive,
        },
      };
    }
    case "removeThread": {
      const list = state.threadsByWorkspace[action.workspaceId] ?? [];
      const filtered = list.filter((thread) => thread.id !== action.threadId);
      const nextActive =
        state.activeThreadIdByWorkspace[action.workspaceId] === action.threadId
          ? filtered[0]?.id ?? null
          : state.activeThreadIdByWorkspace[action.workspaceId] ?? null;
      const key = threadDataKey(state.itemWorkspaceByThread, action.workspaceId, action.threadId);
      const { [key]: _, ...restItems } = state.itemsByThread;
      const { [action.threadId]: __, ...restStatus } = state.threadStatusById;
      const { [action.threadId]: ___, ...restTurns } = state.activeTurnIdByThread;
      const { [action.threadId]: ____, ...restDiffs } = state.turnDiffByThread;
      const { [action.threadId]: _____, ...restPlans } = state.planByThread;
      const { [action.threadId]: ______, ...restParents } = state.threadParentById;
      return {
        ...state,
        threadsByWorkspace: {
          ...state.threadsByWorkspace,
          [action.workspaceId]: filtered,
        },
        itemsByThread: restItems,
        threadStatusById: restStatus,
        activeTurnIdByThread: restTurns,
        turnDiffByThread: restDiffs,
        planByThread: restPlans,
        threadParentById: restParents,
        activeThreadIdByWorkspace: {
          ...state.activeThreadIdByWorkspace,
          [action.workspaceId]: nextActive,
        },
      };
    }
    case "setThreadParent": {
      if (!action.parentId || action.parentId === action.threadId) {
        return state;
      }
      if (state.threadParentById[action.threadId] === action.parentId) {
        return state;
      }
      return {
        ...state,
        threadParentById: {
          ...state.threadParentById,
          [action.threadId]: action.parentId,
        },
      };
    }
    case "markProcessing": {
      const previous = state.threadStatusById[action.threadId];
      const wasProcessing = previous?.isProcessing ?? false;
      const startedAt = previous?.processingStartedAt ?? null;
      const lastDurationMs = previous?.lastDurationMs ?? null;
      const hasUnread = previous?.hasUnread ?? false;
      const isReviewing = previous?.isReviewing ?? false;
      if (action.isProcessing) {
        const nextStartedAt =
          wasProcessing && startedAt ? startedAt : action.timestamp;
        const nextStatus: ThreadStatus = {
          isProcessing: true,
          hasUnread,
          isReviewing,
          processingStartedAt: nextStartedAt,
          lastDurationMs,
        };
        if (previous && statusEquals(previous, nextStatus)) {
          return state;
        }
        return {
          ...state,
          threadStatusById: {
            ...state.threadStatusById,
            [action.threadId]: nextStatus,
          },
        };
      }
      const nextDuration =
        wasProcessing && startedAt
          ? Math.max(0, action.timestamp - startedAt)
          : lastDurationMs ?? null;
      const nextStatus: ThreadStatus = {
        isProcessing: false,
        hasUnread,
        isReviewing,
        processingStartedAt: null,
        lastDurationMs: nextDuration,
      };
      if (previous && statusEquals(previous, nextStatus)) {
        return state;
      }
      return {
        ...state,
        threadStatusById: {
          ...state.threadStatusById,
          [action.threadId]: nextStatus,
        },
      };
    }
    case "setActiveTurnId":
      return {
        ...state,
        activeTurnIdByThread: {
          ...state.activeTurnIdByThread,
          [action.threadId]: action.turnId,
        },
      };
    case "markReviewing": {
      const previous = state.threadStatusById[action.threadId];
      const nextStatus: ThreadStatus = {
        isProcessing: previous?.isProcessing ?? false,
        hasUnread: previous?.hasUnread ?? false,
        isReviewing: action.isReviewing,
        processingStartedAt: previous?.processingStartedAt ?? null,
        lastDurationMs: previous?.lastDurationMs ?? null,
      };
      if (previous && statusEquals(previous, nextStatus)) {
        return state;
      }
      return {
        ...state,
        threadStatusById: {
          ...state.threadStatusById,
          [action.threadId]: nextStatus,
        },
      };
    }
    case "markUnread": {
      const previous = state.threadStatusById[action.threadId];
      const nextStatus: ThreadStatus = {
        isProcessing: previous?.isProcessing ?? false,
        hasUnread: action.hasUnread,
        isReviewing: previous?.isReviewing ?? false,
        processingStartedAt: previous?.processingStartedAt ?? null,
        lastDurationMs: previous?.lastDurationMs ?? null,
      };
      if (previous && statusEquals(previous, nextStatus)) {
        return state;
      }
      return {
        ...state,
        threadStatusById: {
          ...state.threadStatusById,
          [action.threadId]: nextStatus,
        },
      };
    }
    case "setThreadName": {
      const list = state.threadsByWorkspace[action.workspaceId] ?? [];
      if (!list.length) {
        return state;
      }
      let didChange = false;
      const next = list.map((thread) => {
        if (thread.id !== action.threadId || thread.name === action.name) {
          return thread;
        }
        didChange = true;
        return { ...thread, name: action.name };
      });
      if (!didChange) {
        return state;
      }
      return {
        ...state,
        threadsByWorkspace: {
          ...state.threadsByWorkspace,
          [action.workspaceId]: next,
        },
      };
    }
    case "mergeThreadSummary": {
      const list = state.threadsByWorkspace[action.workspaceId] ?? [];
      if (!list.length) {
        return state;
      }
      let didChange = false;
      const next = list.map((thread) => {
        if (thread.id !== action.threadId) {
          return thread;
        }
        const patchEntries = Object.entries(action.patch).filter(
          ([, value]) => value !== undefined,
        ) as Array<[keyof typeof action.patch, NonNullable<(typeof action.patch)[keyof typeof action.patch]>]>;
        if (!patchEntries.length) {
          return thread;
        }
        let nextThread = thread;
        patchEntries.forEach(([key, value]) => {
          if (nextThread[key as keyof ThreadSummary] === value) {
            return;
          }
          nextThread = {
            ...nextThread,
            [key]: value,
          };
          didChange = true;
        });
        return nextThread;
      });
      if (!didChange) {
        return state;
      }
      return {
        ...state,
        threadsByWorkspace: {
          ...state.threadsByWorkspace,
          [action.workspaceId]: next,
        },
      };
    }
    case "setThreadTimestamp": {
      const list = state.threadsByWorkspace[action.workspaceId] ?? [];
      if (!list.length) {
        return state;
      }
      let didChange = false;
      const next = list.map((thread) => {
        if (thread.id !== action.threadId) {
          return thread;
        }
        const current = thread.updatedAt ?? 0;
        if (current >= action.timestamp) {
          return thread;
        }
        didChange = true;
        return { ...thread, updatedAt: action.timestamp };
      });
      if (!didChange) {
        return state;
      }
      const sorted = prefersUpdatedSort(state, action.workspaceId)
        ? [
            ...next.filter((thread) => thread.id === action.threadId),
            ...next.filter((thread) => thread.id !== action.threadId),
          ]
        : next;
      return {
        ...state,
        threadsByWorkspace: {
          ...state.threadsByWorkspace,
          [action.workspaceId]: sorted,
        },
      };
    }
    case "setThreads": {
      const hidden = state.hiddenThreadIdsByWorkspace[action.workspaceId] ?? {};
      const visibleThreads = action.threads.filter(
        (thread) =>
          !hidden[thread.id] &&
          !state.threadResets[historyKey(action.workspaceId, thread.id)]?.deleted,
      );
      const preserveAnchors = action.preserveAnchors === true;
      if (!preserveAnchors) {
        const currentActiveThreadId =
          state.activeThreadIdByWorkspace[action.workspaceId] ?? null;
        const activeThreadStillVisible = currentActiveThreadId
          ? visibleThreads.some((thread) => thread.id === currentActiveThreadId)
          : false;
        return {
          ...state,
          threadsByWorkspace: {
            ...state.threadsByWorkspace,
            [action.workspaceId]: visibleThreads,
          },
          activeThreadIdByWorkspace: {
            ...state.activeThreadIdByWorkspace,
            [action.workspaceId]: activeThreadStillVisible
              ? currentActiveThreadId
              : (visibleThreads[0]?.id ?? null),
          },
          threadSortKeyByWorkspace: {
            ...state.threadSortKeyByWorkspace,
            [action.workspaceId]: action.sortKey,
          },
        };
      }
      const existingThreads = state.threadsByWorkspace[action.workspaceId] ?? [];
      const existingById = new Map(
        existingThreads.map((thread) => [thread.id, thread] as const),
      );
      const reconciled = [...visibleThreads];
      const includedIds = new Set(reconciled.map((thread) => thread.id));
      const freshenAnchorSummary = (summary: ThreadSummary) => {
        const lastMessageTimestamp =
          state.lastAgentMessageByThread[summary.id]?.timestamp ?? 0;
        const processingStartedAt =
          state.threadStatusById[summary.id]?.processingStartedAt ?? 0;
        const nextUpdatedAt = Math.max(
          summary.updatedAt ?? 0,
          lastMessageTimestamp,
          processingStartedAt,
        );
        if (nextUpdatedAt <= (summary.updatedAt ?? 0)) {
          return summary;
        }
        return {
          ...summary,
          updatedAt: nextUpdatedAt,
        };
      };
      const appendExistingAnchor = (threadId: string | null | undefined) => {
        if (!threadId || hidden[threadId] || includedIds.has(threadId)) {
          return;
        }
        const summary = existingById.get(threadId);
        if (!summary) {
          return;
        }
        reconciled.push(freshenAnchorSummary(summary));
        includedIds.add(threadId);
      };

      const activeThreadId = state.activeThreadIdByWorkspace[action.workspaceId];
      appendExistingAnchor(activeThreadId);
      existingThreads.forEach((thread) => {
        if (state.threadStatusById[thread.id]?.isProcessing) {
          appendExistingAnchor(thread.id);
        }
      });

      const seedThreadIds = [...includedIds];
      seedThreadIds.forEach((threadId) => {
        const visited = new Set<string>([threadId]);
        let parentId = state.threadParentById[threadId];
        while (parentId && !visited.has(parentId)) {
          visited.add(parentId);
          appendExistingAnchor(parentId);
          parentId = state.threadParentById[parentId];
        }
      });

      return {
        ...state,
        threadsByWorkspace: {
          ...state.threadsByWorkspace,
          [action.workspaceId]: reconciled,
        },
        threadSortKeyByWorkspace: {
          ...state.threadSortKeyByWorkspace,
          [action.workspaceId]: action.sortKey,
        },
      };
    }
    case "setThreadListLoading":
      return {
        ...state,
        threadListLoadingByWorkspace: {
          ...state.threadListLoadingByWorkspace,
          [action.workspaceId]: action.isLoading,
        },
      };
    case "setThreadResumeLoading":
      return {
        ...state,
        threadResumeLoadingById: {
          ...state.threadResumeLoadingById,
          [action.threadId]: action.isLoading,
        },
      };
    case "setThreadListPaging":
      return {
        ...state,
        threadListPagingByWorkspace: {
          ...state.threadListPagingByWorkspace,
          [action.workspaceId]: action.isLoading,
        },
      };
    case "setThreadListCursor":
      return {
        ...state,
        threadListCursorByWorkspace: {
          ...state.threadListCursorByWorkspace,
          [action.workspaceId]: action.cursor,
        },
      };
    default:
      return state;
  }
}
