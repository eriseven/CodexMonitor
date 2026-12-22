import { historyKey } from "./threadHistory";
import type { ToolUpdate } from "@utils/appServerEvents";
import {
  reduceHistory,
  trackHistoryChanges,
  type HistoryAction,
  type ThreadHistory,
} from "./threadReducer/threadHistorySlice";
import type {
  AccountSnapshot,
  ApprovalRequest,
  ConversationItem,
  RateLimitSnapshot,
  RequestUserInputRequest,
  ThreadListSortKey,
  ThreadSummary,
  ThreadRuntime,
  ThreadResets,
  ThreadTokenUsage,
  TurnPlan,
} from "@/types";
import { CHAT_SCROLLBACK_DEFAULT } from "@utils/chatScrollback";
import { reduceThreadItems } from "./threadReducer/threadItemsSlice";
import { reduceThreadLifecycle } from "./threadReducer/threadLifecycleSlice";
import { reduceThreadConfig } from "./threadReducer/threadConfigSlice";
import { reduceThreadQueue } from "./threadReducer/threadQueueSlice";
import { reduceThreadSnapshots } from "./threadReducer/threadSnapshotSlice";

type ThreadActivityStatus = {
  isProcessing: boolean;
  hasUnread: boolean;
  isReviewing: boolean;
  processingStartedAt: number | null;
  lastDurationMs: number | null;
};

export type ThreadState = {
  activeThreadIdByWorkspace: Record<string, string | null>;
  itemWorkspaceByThread: Record<string, string>;
  threadResets: ThreadResets;
  runtimeByThread: Record<string, ThreadRuntime>;
  historyByThread: Record<string, ThreadHistory>;
  itemsByThread: Record<string, ConversationItem[]>;
  maxItemsPerThread: number | null;
  threadsByWorkspace: Record<string, ThreadSummary[]>;
  hiddenThreadIdsByWorkspace: Record<string, Record<string, true>>;
  threadParentById: Record<string, string>;
  threadStatusById: Record<string, ThreadActivityStatus>;
  threadResumeLoadingById: Record<string, boolean>;
  threadListLoadingByWorkspace: Record<string, boolean>;
  threadListPagingByWorkspace: Record<string, boolean>;
  threadListCursorByWorkspace: Record<string, string | null>;
  threadSortKeyByWorkspace: Record<string, ThreadListSortKey>;
  activeTurnIdByThread: Record<string, string | null>;
  turnDiffByThread: Record<string, string>;
  approvals: ApprovalRequest[];
  userInputRequests: RequestUserInputRequest[];
  tokenUsageByThread: Record<string, ThreadTokenUsage>;
  rateLimitsByWorkspace: Record<string, RateLimitSnapshot | null>;
  accountByWorkspace: Record<string, AccountSnapshot | null>;
  planByThread: Record<string, TurnPlan | null>;
  lastAgentMessageByThread: Record<string, { text: string; timestamp: number }>;
};

export type ThreadAction =
  | HistoryAction
  | { type: "resetThread"; threadId: string; workspaceId: string; resets: ThreadResets }
  | { type: "clearRuntime"; workspaceId?: string; threadId?: string }
  | {
      type: "runtimeSettings";
      threadId: string;
      workspaceId: string;
      settings: NonNullable<ThreadRuntime["settings"]>;
    }
  | { type: "threadNotice"; threadId: string; workspaceId: string; notice: string }
  | ({ type: "toolUpdate"; workspaceId: string } & ToolUpdate)
  | { type: "finishTools"; workspaceId: string; threadId: string; turnId?: string }
  | { type: "setActiveThreadId"; workspaceId: string; threadId: string | null }
  | { type: "setMaxItemsPerThread"; maxItemsPerThread: number | null }
  | { type: "ensureThread"; workspaceId: string; threadId: string }
  | { type: "hideThread"; workspaceId: string; threadId: string }
  | { type: "removeThread"; workspaceId: string; threadId: string }
  | { type: "setThreadParent"; threadId: string; parentId: string }
  | {
      type: "markProcessing";
      threadId: string;
      isProcessing: boolean;
      timestamp: number;
    }
  | { type: "markReviewing"; threadId: string; isReviewing: boolean }
  | { type: "markUnread"; threadId: string; hasUnread: boolean }
  | { type: "addAssistantMessage"; threadId: string; text: string }
  | { type: "setThreadName"; workspaceId: string; threadId: string; name: string }
  | {
      type: "mergeThreadSummary";
      workspaceId: string;
      threadId: string;
      patch: Partial<
        Pick<
          ThreadSummary,
          "isSubagent" | "subagentNickname" | "subagentRole" | "createdAt"
        >
      >;
    }
  | {
      type: "setThreadTimestamp";
      workspaceId: string;
      threadId: string;
      timestamp: number;
    }
  | {
      type: "appendAgentDelta";
      turnId?: string;
      workspaceId: string;
      threadId: string;
      itemId: string;
      delta: string;
      hasCustomName: boolean;
    }
  | {
      type: "completeAgentMessage";
      turnId?: string;
      workspaceId: string;
      threadId: string;
      itemId: string;
      text: string;
      hasCustomName: boolean;
    }
  | {
      type: "upsertItem";
      toolStartedAt?: number;
      workspaceId: string;
      threadId: string;
      item: ConversationItem;
      hasCustomName?: boolean;
    }
  | { type: "setThreadItems"; threadId: string; items: ConversationItem[] }
  | {
      type: "appendReasoningSummary";
      workspaceId?: string;
      threadId: string;
      itemId: string;
      delta: string;
    }
  | {
      type: "appendReasoningSummaryBoundary";
      workspaceId?: string;
      threadId: string;
      itemId: string;
    }
  | {
      type: "appendReasoningContent";
      workspaceId?: string;
      threadId: string;
      itemId: string;
      delta: string;
    }
  | {
      type: "appendPlanDelta";
      workspaceId?: string;
      threadId: string;
      itemId: string;
      delta: string;
    }
  | {
      type: "appendToolOutput";
      turnId?: string;
      workspaceId?: string;
      threadId: string;
      itemId: string;
      delta: string;
    }
  | {
      type: "setThreads";
      workspaceId: string;
      threads: ThreadSummary[];
      sortKey: ThreadListSortKey;
      preserveAnchors?: boolean;
    }
  | {
      type: "setThreadListLoading";
      workspaceId: string;
      isLoading: boolean;
    }
  | {
      type: "setThreadResumeLoading";
      threadId: string;
      isLoading: boolean;
    }
  | {
      type: "setThreadListPaging";
      workspaceId: string;
      isLoading: boolean;
    }
  | {
      type: "setThreadListCursor";
      workspaceId: string;
      cursor: string | null;
    }
  | { type: "serverRequestFailed"; request: ApprovalRequest | RequestUserInputRequest }
  | { type: "addApproval"; approval: ApprovalRequest }
  | { type: "removeApproval"; requestId: number | string; workspaceId: string }
  | { type: "addUserInputRequest"; request: RequestUserInputRequest }
  | {
      type: "removeUserInputRequest";
      requestId: number | string;
      workspaceId: string;
    }
  | { type: "setThreadTokenUsage"; threadId: string; tokenUsage: ThreadTokenUsage }
  | {
      type: "setRateLimits";
      workspaceId: string;
      rateLimits: RateLimitSnapshot | null;
    }
  | {
      type: "setAccountInfo";
      workspaceId: string;
      account: AccountSnapshot | null;
    }
  | { type: "setActiveTurnId"; threadId: string; turnId: string | null }
  | { type: "setThreadTurnDiff"; threadId: string; diff: string }
  | { type: "setThreadPlan"; threadId: string; plan: TurnPlan | null }
  | { type: "clearThreadPlan"; threadId: string }
  | {
      type: "setLastAgentMessage";
      threadId: string;
      text: string;
      timestamp: number;
    };

const emptyItems: Record<string, ConversationItem[]> = {};

export const initialState: ThreadState = {
  activeThreadIdByWorkspace: {},
  itemWorkspaceByThread: {},
  threadResets: {},
  runtimeByThread: {},
  historyByThread: {},
  itemsByThread: emptyItems,
  maxItemsPerThread: CHAT_SCROLLBACK_DEFAULT,
  threadsByWorkspace: {},
  hiddenThreadIdsByWorkspace: {},
  threadParentById: {},
  threadStatusById: {},
  threadResumeLoadingById: {},
  threadListLoadingByWorkspace: {},
  threadListPagingByWorkspace: {},
  threadListCursorByWorkspace: {},
  threadSortKeyByWorkspace: {},
  activeTurnIdByThread: {},
  turnDiffByThread: {},
  approvals: [],
  userInputRequests: [],
  tokenUsageByThread: {},
  rateLimitsByWorkspace: {},
  accountByWorkspace: {},
  planByThread: {},
  lastAgentMessageByThread: {},
};

type ThreadSliceReducer = (state: ThreadState, action: ThreadAction) => ThreadState;

const threadSliceReducers: ThreadSliceReducer[] = [
  reduceThreadLifecycle,
  reduceThreadConfig,
  reduceThreadItems,
  reduceThreadQueue,
  reduceThreadSnapshots,
];

export function threadReducer(state: ThreadState, action: ThreadAction): ThreadState {
  if (
    "workspaceId" in action &&
    action.workspaceId &&
    "threadId" in action &&
    action.threadId &&
    state.threadResets[historyKey(action.workspaceId, action.threadId)]?.deleted
  )
    return state;
  if (
    (action.type === "historyStart" ||
      action.type === "ensureThread" ||
      action.type === "upsertItem" ||
      action.type === "appendAgentDelta" ||
      action.type === "completeAgentMessage") &&
    !state.itemWorkspaceByThread[action.threadId]
  ) {
    state = {
      ...state,
      itemWorkspaceByThread: {
        ...state.itemWorkspaceByThread,
        [action.threadId]: action.workspaceId,
      },
    };
  }
  switch (action.type) {
    case "historyCreated":
    case "historyStart":
    case "historyCancel":
    case "historyFailed":
    case "historyPage":
    case "historyReset":
      return reduceHistory(state, action);
  }
  for (const reduceSlice of threadSliceReducers) {
    const nextState = reduceSlice(state, action);
    if (nextState !== state) {
      return trackHistoryChanges(state, nextState, action);
    }
  }
  return trackHistoryChanges(state, state, action);
}
