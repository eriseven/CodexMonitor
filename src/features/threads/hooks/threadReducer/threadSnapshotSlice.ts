import { historyKey } from "../threadHistory";
import type { ThreadAction, ThreadState } from "../useThreadsReducer";

export function reduceThreadSnapshots(
  state: ThreadState,
  action: ThreadAction,
): ThreadState {
  switch (action.type) {
    case "clearRuntime": {
      const runtimeByThread = { ...state.runtimeByThread };
      for (const key of Object.keys(runtimeByThread)) {
        const [workspace, thread] = JSON.parse(key);
        if (
          (!action.workspaceId || action.workspaceId === workspace) &&
          (!action.threadId || action.threadId === thread)
        )
          delete runtimeByThread[key];
      }
      return { ...state, runtimeByThread };
    }
    case "threadNotice":
    case "runtimeSettings": {
      const { workspaceId, threadId } = action;
      if (state.hiddenThreadIdsByWorkspace[workspaceId]?.[threadId]) return state;
      const key = historyKey(workspaceId, threadId);
      const runtime = state.runtimeByThread[key] ?? {};
      const notices = runtime.notices ?? [];
      if (action.type === "threadNotice" && notices.includes(action.notice)) return state;
      const next =
        action.type === "runtimeSettings"
          ? { ...runtime, settings: action.settings }
          : { ...runtime, notices: [...notices, action.notice].slice(-8) };
      return { ...state, runtimeByThread: { ...state.runtimeByThread, [key]: next } };
    }
    case "setLastAgentMessage":
      if (
        state.lastAgentMessageByThread[action.threadId]?.timestamp >= action.timestamp
      ) {
        return state;
      }
      return {
        ...state,
        lastAgentMessageByThread: {
          ...state.lastAgentMessageByThread,
          [action.threadId]: { text: action.text, timestamp: action.timestamp },
        },
      };
    case "setThreadTokenUsage":
      return {
        ...state,
        tokenUsageByThread: {
          ...state.tokenUsageByThread,
          [action.threadId]: action.tokenUsage,
        },
      };
    case "setRateLimits":
      return {
        ...state,
        rateLimitsByWorkspace: {
          ...state.rateLimitsByWorkspace,
          [action.workspaceId]: action.rateLimits,
        },
      };
    case "setAccountInfo":
      return {
        ...state,
        accountByWorkspace: {
          ...state.accountByWorkspace,
          [action.workspaceId]: action.account,
        },
      };
    case "setThreadTurnDiff":
      return {
        ...state,
        turnDiffByThread: {
          ...state.turnDiffByThread,
          [action.threadId]: action.diff,
        },
      };
    case "setThreadPlan":
      return {
        ...state,
        planByThread: {
          ...state.planByThread,
          [action.threadId]: action.plan,
        },
      };
    case "clearThreadPlan":
      return {
        ...state,
        planByThread: {
          ...state.planByThread,
          [action.threadId]: null,
        },
      };
    default:
      return state;
  }
}
