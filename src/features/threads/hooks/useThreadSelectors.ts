import { threadDataKey } from "./threadHistory";
import { useMemo } from "react";
import type { ConversationItem } from "@/types";
import type { ThreadState } from "./useThreadsReducer";
import {
  getActiveItemsForThread,
  getActiveThreadIdForWorkspace,
} from "./threadSelectorsHelpers";

type UseThreadSelectorsOptions = {
  activeWorkspaceId: string | null;
  activeThreadIdByWorkspace: ThreadState["activeThreadIdByWorkspace"];
  itemWorkspaceByThread?: ThreadState["itemWorkspaceByThread"];
  itemsByThread: ThreadState["itemsByThread"];
  threadsByWorkspace: ThreadState["threadsByWorkspace"];
};

export function useThreadSelectors({
  activeWorkspaceId,
  activeThreadIdByWorkspace,
  itemWorkspaceByThread,
  itemsByThread,
  threadsByWorkspace,
}: UseThreadSelectorsOptions) {
  const activeThreadId = useMemo(
    () => getActiveThreadIdForWorkspace(activeWorkspaceId, activeThreadIdByWorkspace),
    [activeThreadIdByWorkspace, activeWorkspaceId],
  );

  const activeWorkspaceThreads = activeWorkspaceId
    ? threadsByWorkspace[activeWorkspaceId]
    : undefined;

  const activeItems = useMemo<ConversationItem[]>(
    () =>
      getActiveItemsForThread({
        activeThreadId:
          activeThreadId && itemWorkspaceByThread
            ? threadDataKey(itemWorkspaceByThread, activeWorkspaceId, activeThreadId)
            : activeThreadId,
        itemsByThread,
        threads: activeWorkspaceThreads,
      }),
    [
      activeThreadId,
      activeWorkspaceId,
      activeWorkspaceThreads,
      itemWorkspaceByThread,
      itemsByThread,
    ],
  );

  return { activeThreadId, activeItems };
}
