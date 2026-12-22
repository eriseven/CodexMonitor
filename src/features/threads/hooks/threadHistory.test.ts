import { beforeEach, describe, expect, it, vi } from "vitest";
import { listThreadItems, listThreadTurns } from "@services/tauri";
import { historyPage } from "./threadHistory";
import { readInitialHistory } from "./threadHistoryRequests";
import { initialState, threadReducer, type ThreadState } from "./useThreadsReducer";

vi.mock("@services/tauri", () => ({ listThreadItems: vi.fn(), listThreadTurns: vi.fn() }));

const target = { workspaceId: "w", threadId: "t", generation: 1 };
function entry(n: number, text = "same") {
  return { turnId: "one", item: { id: String(n), type: "agentMessage", text } };
}
function open(state: ThreadState, older = false) {
  return threadReducer(state, {
    ...target,
    type: "historyStart",
    load: older ? "older" : "initial",
  });
}
function commit(
  state: ThreadState,
  data: unknown[],
  nextCursor: string | null,
  cursor: string | null = null,
) {
  return threadReducer(state, {
    ...target,
    type: "historyPage",
    page: historyPage("paginated", cursor, { result: { data, nextCursor } }),
  });
}

describe("history protocol", () => {
  const anchors = { turnsBackwardsCursor: "turns", itemsBackwardsCursor: "items" };
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(listThreadTurns).mockResolvedValue({ result: { data: [] } });
  });

  it("uses independent inclusive anchors and never renders turn summaries", async () => {
    vi.mocked(listThreadTurns).mockResolvedValue({
      result: { data: [{ id: "one", items: [entry(8).item] }] },
    });
    vi.mocked(listThreadItems).mockResolvedValue({
      result: { data: [entry(2), entry(1)], backwardsCursor: "wrong" },
    });
    const { page } = await readInitialHistory("w", "t", anchors, undefined, vi.fn());
    expect(listThreadTurns).toHaveBeenCalledWith("w", "t", "turns", "notLoaded");
    expect(listThreadItems).toHaveBeenCalledWith("w", "t", "items");
    expect(page.items.map((i) => [i.id, i.turnId])).toEqual([
      ["1", "one"],
      ["2", "one"],
    ]);
    expect(page.nextCursor).toBeNull();
  });

  it("uses only full turns for legacy, reversing turns but preserving tool order", async () => {
    vi.mocked(listThreadTurns).mockResolvedValue({
      result: {
        data: [
          { id: "b", items: [entry(3).item] },
          {
            id: "a",
            items: [
              entry(1).item,
              { id: "tool", type: "commandExecution", command: "echo 1" },
              entry(2).item,
            ],
          },
        ],
      },
    });
    const { page } = await readInitialHistory("w", "t", anchors, "legacy", vi.fn());
    expect(listThreadItems).not.toHaveBeenCalled();
    expect(listThreadTurns).toHaveBeenCalledWith("w", "t", "turns", "full");
    expect(page.items.map((i) => i.id)).toEqual(["1", "tool", "2", "3"]);
  });

  it("switches only for an item method error and uses the turn anchor", async () => {
    vi.mocked(listThreadItems).mockResolvedValue({ error: { code: -32601 } });
    const fallback = vi.fn();
    const { page } = await readInitialHistory("w", "t", anchors, undefined, fallback);
    expect(page.mode).toBe("legacy");
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(listThreadTurns).toHaveBeenLastCalledWith("w", "t", "turns", "full");
    expect(listThreadItems).toHaveBeenCalledTimes(1);
  });

  it.each([-32001, 401, -32602])(
    "does not misclassify rpc %s or transport errors",
    async (code) => {
      const fallback = vi.fn();
      vi.mocked(listThreadItems)
        .mockResolvedValueOnce({ error: { code } })
        .mockRejectedValueOnce(new Error("timeout"));
      await expect(readInitialHistory("w", "t", {}, null, fallback)).rejects.toMatchObject({
        code,
      });
      await expect(readInitialHistory("w", "t", {}, null, fallback)).rejects.toThrow(
        "timeout",
      );
      expect(fallback).not.toHaveBeenCalled();
    },
  );
});

describe("history reducer", () => {
  it("merges boundary overlaps at commit time, keeps local input, live deltas and final text", () => {
    let state = open(initialState);
    state = threadReducer(state, {
      ...target,
      type: "upsertItem",
      item: { kind: "message", role: "user", text: "pending", id: "pending" },
    });
    state = threadReducer(state, {
      ...target,
      type: "appendAgentDelta",
      itemId: "6",
      delta: " world",
      hasCustomName: false,
    });
    state = commit(state, [entry(6, "hello"), entry(5)], "a");
    expect(state.itemsByThread.t[2]).toMatchObject({ text: "hello world" });
    state = open(state, true);
    state = threadReducer(state, {
      ...target,
      type: "completeAgentMessage",
      itemId: "6",
      text: "done",
      hasCustomName: false,
    });
    state = commit(state, [entry(6, "stale text"), entry(5), entry(4), entry(3)], "b", "a");
    state = commit(open(state, true), [entry(3), entry(2), entry(1)], "a", "b");
    expect(state.itemsByThread.t.map((i) => i.id)).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "pending",
      "6",
    ]);
    expect(state.itemsByThread.t[6]).toMatchObject({ text: "done" });
    expect(state.historyByThread.t.nextCursor).toBeNull();
  });

  it("aligns legacy replay IDs within a completed turn without collapsing identical messages", () => {
    let state = open(initialState);
    for (const itemId of ["msg_a", "msg_b"]) {
      state = threadReducer(state, {
        ...target,
        type: "completeAgentMessage",
        turnId: "one",
        itemId,
        text: "done",
        hasCustomName: false,
      });
    }
    const page = historyPage("legacy", null, {
      data: [
        {
          id: "one",
          status: "completed",
          itemsView: "full",
          items: [
            { ...entry(1, "saved").item, id: "item-7" },
            { ...entry(2, "saved").item, id: "item-8" },
          ],
        },
        {
          id: "other",
          status: "completed",
          items: [{ ...entry(3, "done").item, id: "item-6" }],
        },
      ],
    });
    state = threadReducer(state, { ...target, type: "historyPage", page });
    expect(state.itemsByThread.t.map((i) => i.id)).toEqual(["item-6", "msg_a", "msg_b"]);
    expect(state.itemsByThread.t[2]).toMatchObject({ turnId: "one", text: "done" });
  });

  it("terminates repeated cursors and requires manual advance across empty or unsupported pages", () => {
    const first = commit(open(initialState), [], "a");
    expect(first.historyByThread.t).toMatchObject({ manual: true, nextCursor: "a" });
    const next = commit(
      open(first, true),
      [{ turnId: "one", item: { type: "unknown", id: "x" } }],
      "a",
      "a",
    );
    expect(next.historyByThread.t.nextCursor).toBeNull();
  });

  it.each([200, 177, null])(
    "retains the newest rows of a 269-item turn with limit %s",
    (limit) => {
      let state: ThreadState = { ...initialState, maxItemsPerThread: limit };
      let n = 269;
      let cursor = null;
      while (n > 0 && !state.historyByThread.t?.limited) {
        const data = Array.from({ length: Math.min(50, n) }, () =>
          entry(n--, "item-" + (n + 1)),
        );
        const next = n ? String(n) : null;
        state = commit(open(state, !!cursor), data, next, cursor);
        cursor = next;
      }
      expect(state.itemsByThread.t.map((i) => i.id)).toEqual(
        Array.from({ length: limit ?? 269 }, (_, index) =>
          String(270 - (limit ?? 269) + index),
        ),
      );
      expect(state.itemsByThread.t[0]).toMatchObject({
        text: "item-" + (270 - (limit ?? 269)),
      });
      expect(state.historyByThread.t.limited).toBe(limit !== null);
      expect(state.historyByThread.t.nextCursor).toBeNull();
      if (limit !== null) {
        state = threadReducer(state, {
          type: "setMaxItemsPerThread",
          maxItemsPerThread: null,
        });
        expect(state.historyByThread.t).toMatchObject({ restart: true, limited: false });
      }
    },
  );
});
