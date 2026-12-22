import { listThreadItems, listThreadTurns } from "@services/tauri";
import {
  cursorValue,
  historyPage,
  HistoryRpcError,
  recentTurns,
  type HistoryMode,
} from "./threadHistory";

export async function readHistoryPage(
  workspaceId: string,
  threadId: string,
  mode: HistoryMode,
  cursor: string | null,
) {
  const response =
    mode === "legacy"
      ? await listThreadTurns(workspaceId, threadId, cursor, "full")
      : await listThreadItems(workspaceId, threadId, cursor);
  return historyPage(mode, cursor, response);
}

export async function readInitialHistory(
  workspaceId: string,
  threadId: string,
  result: Record<string, unknown>,
  mode: unknown,
  onLegacyFallback: () => void,
) {
  const turns = cursorValue(result.turnsBackwardsCursor);
  if (mode !== "legacy") {
    const items = cursorValue(result.itemsBackwardsCursor);
    const [headers, body] = await Promise.all([
      listThreadTurns(workspaceId, threadId, turns, "notLoaded").then(recentTurns),
      readHistoryPage(workspaceId, threadId, "paginated", items).catch((error) => {
        // Only an explicit method-not-found *reply to the item request* qualifies.
        if (error instanceof HistoryRpcError && error.code === -32601) return null;
        throw error;
      }),
    ]);
    if (body) return { page: body, headers };
    onLegacyFallback();
  }
  const page = await readHistoryPage(workspaceId, threadId, "legacy", turns);
  return { page, headers: page.turns };
}
