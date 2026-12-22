import { CHAT_SCROLLBACK_DEFAULT } from "@utils/chatScrollback";
import type { ThreadAction, ThreadState } from "../useThreadsReducer";

function normalizeMaxItemsPerThread(value: number | null): number | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return CHAT_SCROLLBACK_DEFAULT;
  }
  return Math.floor(value);
}

export function reduceThreadConfig(state: ThreadState, action: ThreadAction): ThreadState {
  switch (action.type) {
    case "setMaxItemsPerThread": {
      const normalized = normalizeMaxItemsPerThread(action.maxItemsPerThread);
      if (state.maxItemsPerThread === normalized) {
        return state;
      }

      let itemsByThread = state.itemsByThread;
      if (normalized !== null) {
        for (const [threadId, items] of Object.entries(state.itemsByThread)) {
          if (items.length <= normalized) {
            continue;
          }
          if (itemsByThread === state.itemsByThread) {
            itemsByThread = { ...state.itemsByThread };
          }
          itemsByThread[threadId] = items.slice(-normalized);
        }
      }

      const historyByThread = { ...state.historyByThread };
      for (const [id, history] of Object.entries(historyByThread)) {
        const length = state.itemsByThread[id]?.length ?? 0;
        const limited =
          normalized !== null &&
          (length > normalized ||
            (length === normalized && (!!history.nextCursor || history.limited)));
        if (limited || history.limited) {
          // A trimmed page cannot safely be continued from its end cursor.
          historyByThread[id] = {
            ...history,
            limited,
            restart: !limited,
            nextCursor: null,
            error: history.error === "older" ? undefined : history.error,
          };
        }
      }
      return {
        ...state,
        historyByThread,
        maxItemsPerThread: normalized,
        itemsByThread,
      };
    }
    default:
      return state;
  }
}
