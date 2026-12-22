import type { ResumeHydrationPlan } from "@threads/utils/threadActionHelpers";
import type { ThreadAction, ThreadState } from "../useThreadsReducer";
import {
  historyItemKey,
  mergeHistoryPage,
  threadDataKey,
  type HistoryChanges,
  type HistoryMode,
  type HistoryPage,
} from "../threadHistory";
import { reduceThreadLifecycle } from "./threadLifecycleSlice";
import { reduceThreadSnapshots } from "./threadSnapshotSlice";

type Load = "initial" | "older";
export type ThreadHistory = {
  workspaceId: string;
  generation: number;
  mode?: HistoryMode;
  nextCursor: string | null;
  seen: ReadonlySet<string>;
  loading?: Load;
  error?: Load;
  limited?: boolean;
  restart?: boolean;
  manual?: boolean;
  changes: HistoryChanges | null;
};

type Target = { workspaceId: string; threadId: string; generation: number };
export type HistoryAction =
  | { type: "historyCreated"; workspaceId: string; threadId: string }
  | (Target & { type: "historyStart"; load: Load })
  | (Target & { type: "historyFailed" })
  | (Target & { type: "historyCancel" })
  | (Target & { type: "historyPage"; page: HistoryPage; plan?: ResumeHydrationPlan })
  | {
      type: "historyReset";
      threadId: string;
      workspaceId: string;
      recovery?: "retry" | "restart";
    };

function emptyChanges(): HistoryChanges {
  return {
    changed: new Set(),
    streaming: new Set(),
    turn: false,
    processing: false,
    review: false,
    preview: false,
    name: false,
  };
}

function update(state: ThreadState, id: string, history: ThreadHistory): ThreadState {
  return { ...state, historyByThread: { ...state.historyByThread, [id]: history } };
}

function hydrate(
  state: ThreadState,
  workspaceId: string,
  threadId: string,
  plan: ResumeHydrationPlan,
  changes: HistoryChanges,
) {
  let next = state;
  const key = threadDataKey(state.itemWorkspaceByThread, workspaceId, threadId);
  if (!changes.turn && !changes.processing) {
    next = reduceThreadLifecycle(next, {
      type: "markProcessing",
      threadId: key,
      isProcessing: plan.shouldMarkProcessing,
      timestamp: plan.processingTimestamp,
    });
  }
  if (!changes.turn && (!changes.processing || plan.resumedActiveTurnId)) {
    next = reduceThreadLifecycle(next, {
      type: "setActiveTurnId",
      threadId: key,
      turnId: plan.resumedActiveTurnId,
    });
  }
  if (!changes.review && plan.reviewing !== null) {
    next = reduceThreadLifecycle(next, {
      type: "markReviewing",
      threadId: key,
      isReviewing: plan.reviewing,
    });
  }
  if (!changes.name && plan.threadName) {
    next = reduceThreadLifecycle(next, {
      type: "setThreadName",
      workspaceId,
      threadId,
      name: plan.threadName,
    });
  }
  if (!changes.preview && plan.lastMessageText && plan.lastMessageTimestamp !== null) {
    next = reduceThreadSnapshots(next, {
      type: "setLastAgentMessage",
      threadId: key,
      text: plan.lastMessageText,
      timestamp: plan.lastMessageTimestamp,
    });
  }
  return next;
}

export function reduceHistory(state: ThreadState, action: HistoryAction): ThreadState {
  const { threadId, workspaceId } = action;
  const key = threadDataKey(state.itemWorkspaceByThread, workspaceId, threadId);
  const previous = state.historyByThread[key];
  if (action.type === "historyCreated") {
    return update(state, key, {
      workspaceId,
      generation: 0,
      nextCursor: null,
      seen: new Set(),
      changes: null,
    });
  }
  if (action.type === "historyReset") {
    if (!previous || previous.workspaceId !== workspaceId) return state;
    if (action.recovery && (previous.generation || previous.limited)) {
      return update(state, key, {
        ...previous,
        loading: undefined,
        error: action.recovery === "retry" ? "initial" : undefined,
        restart: action.recovery === "restart",
        nextCursor: null,
        limited: false,
        changes: null,
      });
    }
    const historyByThread = { ...state.historyByThread };
    delete historyByThread[key];
    return { ...state, historyByThread };
  }
  if (action.type === "historyStart") {
    const same = previous?.workspaceId === workspaceId;
    return update(state, key, {
      nextCursor: null,
      seen: new Set(),
      ...(same ? previous : {}),
      workspaceId,
      generation: action.generation,
      loading: action.load,
      error: undefined,
      changes: action.load === "initial" ? emptyChanges() : null,
    });
  }
  if (
    !previous?.loading ||
    previous.workspaceId !== workspaceId ||
    previous.generation !== action.generation
  )
    return state;
  if (action.type === "historyCancel") {
    return update(state, key, {
      ...previous,
      loading: undefined,
      changes: null,
      restart: previous.loading === "initial" || previous.restart,
    });
  }
  if (previous.loading === "older" && (previous.limited || previous.restart)) {
    return update(state, key, { ...previous, loading: undefined });
  }
  if (action.type === "historyFailed") {
    return update(state, key, {
      ...previous,
      loading: undefined,
      error: previous.loading,
      changes: null,
    });
  }
  const { page, plan } = action;
  const { changes } = previous;
  const current = state.itemsByThread[key] ?? [];
  const limit = state.maxItemsPerThread;
  const activeTurn = changes?.turn
    ? state.activeTurnIdByThread[key]
    : plan?.resumedActiveTurnId;
  const { items, truncated } = mergeHistoryPage(current, page, changes, limit, activeTurn);
  const seen = new Set(changes ? [] : previous.seen);
  if (page.cursor) seen.add(page.cursor);
  const nextCursor = page.nextCursor && !seen.has(page.nextCursor) ? page.nextCursor : null;
  const limited = truncated || (limit !== null && items.length >= limit && !!nextCursor);
  const next = plan && changes ? hydrate(state, workspaceId, threadId, plan, changes) : state;
  return update(
    {
      ...next,
      itemsByThread: { ...next.itemsByThread, [key]: items },
    },
    key,
    {
      workspaceId,
      generation: previous.generation,
      mode: page.mode,
      seen,
      limited,
      changes: null,
      nextCursor: limited ? null : nextCursor,
      manual: !page.items.length || (!changes && items.length === current.length),
    },
  );
}

// Keep only identities touched by live events during a first-page read. The
// reducer, including React-batched events, is the authority at commit time.
export function trackHistoryChanges(
  state: ThreadState,
  next: ThreadState,
  action: ThreadAction,
) {
  if (!("threadId" in action) || !action.threadId) return next;
  const id = threadDataKey(
    state.itemWorkspaceByThread,
    "workspaceId" in action ? action.workspaceId : undefined,
    action.threadId,
  );
  const history = state.historyByThread[id];
  if (!history) return next;
  if (action.type === "removeThread" || action.type === "hideThread") {
    return reduceHistory(next, { ...action, type: "historyReset" });
  }
  const before = state.itemsByThread[id];
  const after = next.itemsByThread[id];
  let result = history;
  if (
    before &&
    after &&
    state.maxItemsPerThread !== null &&
    !history.limited &&
    before !== after &&
    after.length >= state.maxItemsPerThread &&
    (history.nextCursor ||
      (before.length >= state.maxItemsPerThread && before[0]?.id !== after[0]?.id))
  ) {
    result = {
      ...result,
      limited: true,
      nextCursor: null,
      error: history.error === "older" ? undefined : history.error,
    };
  }
  if (history.changes) {
    const changes = { ...history.changes };
    if (action.type === "markProcessing") changes.processing = true;
    if (action.type === "setActiveTurnId") changes.turn = true;
    if (action.type === "markReviewing") changes.review = true;
    if (action.type === "setLastAgentMessage") changes.preview = true;
    if (action.type === "setThreadName" || before !== after) changes.name = true;
    let itemId = "itemId" in action ? action.itemId : null;
    if (action.type === "upsertItem" && before !== after) {
      itemId = historyItemKey(action.item);
      if (action.toolStartedAt !== undefined) changes.processing = true;
    }
    if (action.type === "toolUpdate" || action.type === "appendToolOutput") {
      const tool = after?.find(
        (row) => row.id === action.itemId && (!action.turnId || row.turnId === action.turnId),
      );
      itemId = tool && before !== after ? historyItemKey(tool) : null;
    }
    if (itemId) {
      changes.changed = new Set(changes.changed).add(itemId);
      if (action.type === "appendAgentDelta" || action.type === "completeAgentMessage") {
        changes.streaming = new Set(changes.streaming);
        if (action.type === "appendAgentDelta") changes.streaming.add(itemId);
        else changes.streaming.delete(itemId);
      }
    }
    result = { ...result, changes };
  }
  return result === history ? next : update(next, id, result);
}
