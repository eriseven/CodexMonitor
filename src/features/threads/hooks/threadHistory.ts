import type { ConversationItem } from "@/types";
import { buildItemsFromThread, prepareThreadItems } from "@utils/threadItems";
import { mergeStreamingText } from "./threadReducer/common";

type Row = Record<string, unknown>;
export type HistoryMode = "paginated" | "legacy";
export type HistoryPage = {
  mode: HistoryMode;
  cursor: string | null;
  nextCursor: string | null;
  turns: Row[];
  items: ConversationItem[];
};

export function historyKey(workspaceId: string, threadId: string) {
  return JSON.stringify([workspaceId, threadId]);
}

// Most reducer consumers use Codex's globally unique ID. A second workspace
// serving that same ID must own a different conversation and cursor chain.
export function threadDataKey(
  owners: Record<string, string>,
  workspaceId: string | null | undefined,
  threadId: string,
) {
  return workspaceId && owners[threadId] && owners[threadId] !== workspaceId
    ? historyKey(workspaceId, threadId)
    : threadId;
}

function record(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid thread history response");
  }
  return value as Row;
}

export class HistoryRpcError extends Error {
  constructor(
    readonly code: unknown,
    message: string,
  ) {
    super(message);
  }
}

export function historyResult(response: unknown) {
  const envelope = record(response);
  if (envelope.error) {
    const error = record(envelope.error);
    throw new HistoryRpcError(error.code, String(error.message ?? "History request failed"));
  }
  return "result" in envelope ? record(envelope.result) : envelope;
}

export function cursorValue(value: unknown) {
  if (value == null || value === "") return null;
  if (typeof value !== "string") throw new Error("Invalid history cursor");
  return value;
}

function readPage(response: unknown) {
  const { data, nextCursor } = historyResult(response);
  if (!Array.isArray(data)) throw new Error("Missing history page");
  return { rows: data.map(record).reverse(), nextCursor: cursorValue(nextCursor) };
}

export function recentTurns(response: unknown) {
  return readPage(response).rows;
}

export function historyPage(
  mode: HistoryMode,
  cursor: string | null,
  response: unknown,
): HistoryPage {
  const { rows, nextCursor } = readPage(response);
  const turns: Row[] = [];
  if (mode === "legacy") {
    for (const turn of rows) {
      if (!Array.isArray(turn.items) || (turn.itemsView && turn.itemsView !== "full")) {
        throw new Error("Expected full turn items");
      }
      turns.push(turn);
    }
  } else {
    // A single turn may span pages. Only group adjacent entries within this page.
    let group: { id: string; items: Row[] } | undefined;
    for (const entry of rows) {
      const id = entry.turnId;
      if (typeof id !== "string" || !id) throw new Error("Missing item turn");
      if (group?.id !== id) {
        group = { id, items: [] };
        turns.push(group);
      }
      group.items.push(record(entry.item));
    }
  }
  return { mode, cursor, nextCursor, turns, items: buildItemsFromThread({ turns }) };
}

export type HistoryChanges = {
  changed: Set<string>;
  streaming: Set<string>;
  turn: boolean;
  processing: boolean;
  review: boolean;
  preview: boolean;
  name: boolean;
};

// Legacy replay assigns item-N identifiers, even when the live producer used
// message UUIDs. A full terminal turn is authoritative for its ordered rows.
// Align by turn, row type and occurrence, never by text or across turns.
function alignLegacyRows(page: HistoryPage, current: ConversationItem[]) {
  const completed = new Set(
    page.turns.filter((t) => t.status === "completed").map((t) => t.id),
  );
  const group = (item: ConversationItem) =>
    JSON.stringify([
      item.turnId,
      item.kind,
      item.kind === "message" ? item.role : item.kind === "tool" ? item.toolType : null,
    ]);
  const live = new Map<string, string[]>();
  for (const item of current) {
    if (!item.turnId || !completed.has(item.turnId) || /^item-\d+$/.test(item.id)) continue;
    const key = group(item);
    const ids = live.get(key) ?? [];
    ids.push(item.id);
    live.set(key, ids);
  }
  const positions = new Map<string, number>();
  return page.items.map((item) => {
    if (!/^item-\d+$/.test(item.id)) return item;
    const key = group(item);
    const index = positions.get(key) ?? 0;
    positions.set(key, index + 1);
    const id = live.get(key)?.[index];
    return id ? { ...item, id } : item;
  });
}

export function mergeHistoryPage(
  current: ConversationItem[],
  page: HistoryPage,
  changes: HistoryChanges | null,
  limit: number | null,
  activeTurnId?: string | null,
) {
  // Older reads never rewrite an existing row. A fresh first page replaces the
  // prior snapshot, retaining local-only rows and updates since the request began.
  const incoming = page.mode === "legacy" ? alignLegacyRows(page, current) : page.items;
  const local = new Map(current.map((item) => [item.id, item]));
  const merged = new Map<string, ConversationItem>();
  for (const item of incoming) {
    const existing = local.get(item.id);
    if (!changes && existing) continue;
    if (
      existing &&
      changes &&
      activeTurnId &&
      existing.turnId === activeTurnId &&
      existing.kind === "message" &&
      item.kind === "message" &&
      existing.text.startsWith(item.text)
    ) {
      merged.set(item.id, existing);
    } else if (existing && changes?.changed.has(item.id)) {
      const live = { ...existing, turnId: item.turnId };
      if (
        changes.streaming.has(item.id) &&
        live.kind === "message" &&
        item.kind === "message"
      ) {
        live.text = mergeStreamingText(item.text, live.text);
      }
      merged.set(item.id, live);
    } else {
      merged.set(item.id, item);
    }
  }
  // Anchor pending/local rows to their next shared ID. Appending all unmatched
  // rows would put a pending prompt after the reply it preceded.
  const before = new Map<string, ConversationItem[]>();
  const ordered: ConversationItem[] = [];
  let unmatched: ConversationItem[] = [];
  for (const item of current) {
    if (merged.has(item.id)) {
      if (unmatched.length) before.set(item.id, unmatched);
      unmatched = [];
    } else if (
      !changes ||
      !item.turnId ||
      item.turnId === activeTurnId ||
      changes.changed.has(item.id)
    ) {
      unmatched.push(item);
    }
  }
  for (const item of merged.values()) {
    for (const localItem of before.get(item.id) ?? []) ordered.push(localItem);
    ordered.push(item);
  }
  const rows = ordered.concat(unmatched);
  const items = prepareThreadItems(rows, { maxItemsPerThread: limit });
  return { items, truncated: limit !== null && rows.length > limit };
}
