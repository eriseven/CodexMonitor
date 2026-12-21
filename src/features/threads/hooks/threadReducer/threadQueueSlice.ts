import type { ThreadAction, ThreadState } from "../useThreadsReducer";

export function reduceThreadQueue(state: ThreadState, action: ThreadAction): ThreadState {
  switch (action.type) {
    case "serverRequestFailed": {
      const request = action.request;
      const matches = (item: typeof action.request) =>
        item.request_id === request.request_id && item.workspace_id === request.workspace_id;
      if ("method" in request) {
        // An automatic command approval may have failed before it was queued.
        const approvals = state.approvals.some(matches)
          ? state.approvals.map((item) => (matches(item) ? request : item))
          : [...state.approvals, request];
        return { ...state, approvals };
      }
      return {
        ...state,
        userInputRequests: state.userInputRequests.map((item) => (matches(item) ? request : item)),
      };
    }
    case "addApproval": {
      const exists = state.approvals.some(
        (item) =>
          item.request_id === action.approval.request_id &&
          item.workspace_id === action.approval.workspace_id,
      );
      if (exists) {
        return state;
      }
      return { ...state, approvals: [...state.approvals, action.approval] };
    }
    case "removeApproval":
      return {
        ...state,
        approvals: state.approvals.filter(
          (item) =>
            item.request_id !== action.requestId || item.workspace_id !== action.workspaceId,
        ),
      };
    case "addUserInputRequest": {
      const exists = state.userInputRequests.some(
        (item) =>
          item.request_id === action.request.request_id &&
          item.workspace_id === action.request.workspace_id,
      );
      if (exists) {
        return state;
      }
      return {
        ...state,
        userInputRequests: [...state.userInputRequests, action.request],
      };
    }
    case "removeUserInputRequest":
      return {
        ...state,
        userInputRequests: state.userInputRequests.filter(
          (item) =>
            item.request_id !== action.requestId || item.workspace_id !== action.workspaceId,
        ),
      };
    default:
      return state;
  }
}
