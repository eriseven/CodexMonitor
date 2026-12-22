// @vitest-environment jsdom
import { subscribeErrorToasts } from "@services/toasts";
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppServerEvent, ConversationItem, WorkspaceInfo } from "@/types";
import { Messages } from "@/features/messages/components/Messages";
import { subscribeAppServerEvents } from "@services/events";
import * as ipc from "@services/tauri";
import { useThreads } from "./useThreads";
import { historyPage } from "./threadHistory";
import { buildConversationItem, enrichConversationItemsWithThreads } from "@utils/threadItems";

// jsdom has no module workers. Assert the diff passed to the renderer.
vi.mock("@/features/git/components/PierreDiffBlock", () => ({
  PierreDiffBlock: ({ diff }: { diff: string }) => <pre>{diff}</pre>,
}));
vi.mock("@services/events", () => ({ subscribeAppServerEvents: vi.fn() }));
vi.mock("@services/tauri", () => ({
  resumeThread: vi.fn(),
  listThreadItems: vi.fn(),
  listThreadTurns: vi.fn(),
  listThreads: vi.fn(),
  archiveThread: vi.fn(),
  readThread: vi.fn(),
  sendUserMessage: vi.fn(),
  steerTurn: vi.fn(),
  interruptTurn: vi.fn(),
  respondToServerRequest: vi.fn(),
  respondToUserInputRequest: vi.fn(),
  updateAppSettings: vi.fn(),
  generateRunMetadata: vi.fn(),
}));
const workspace: WorkspaceInfo = {
  id: "w",
  name: "test",
  path: "/tmp/project",
  connected: true,
  settings: { sidebarCollapsed: false },
};
const target = { threadId: "t", turnId: "turn" };
const privateText = "SECRET_BODY_2C";
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const samples = [
  {
    id: "a",
    type: "subAgentActivity",
    agentThreadId: "child",
    agentPath: "/worker",
    kind: "interacted",
  },
  {
    id: "b",
    type: "dynamicToolCall",
    namespace: "tools",
    tool: "inspect",
    arguments: privateText,
    status: "completed",
    success: true,
    contentItems: [
      { type: "inputText", text: "all clear" },
      { type: "inputImage", imageUrl: privateText },
      { type: "inputAudio", audioUrl: privateText },
    ],
  },
  {
    id: "c",
    type: "imageGeneration",
    status: "completed",
    result: png,
    savedPath: privateText,
    revisedPrompt: privateText,
  },
  { id: "d", type: "hookPrompt", fragments: [{ text: privateText, hookRunId: "h" }] },
  { id: "e", type: "sleep", durationMs: 1234 },
  {
    id: "f",
    type: "functionCallOutput",
    name: "read_data",
    output: [
      { type: "input_image", file_id: privateText },
      { type: "encrypted_content", encrypted_content: privateText },
    ],
  },
];
const page = (items: object[], nextCursor: string | null = null) => ({
  data: [...items].reverse().map((item) => ({ turnId: "turn", item })),
  nextCursor,
});
function pending() {
  let resolve!: (response: unknown) => void;
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
let receive: (event: AppServerEvent) => void;
function emit(method: string, params: object, workspace_id = "w", id?: number) {
  act(() => receive({ workspace_id, message: { method, params, id } }));
}
function itemEvent(item: object, method = "item/completed", ws = "w") {
  emit(method, { ...target, item }, ws);
}
const onDebug = vi.fn();
async function open() {
  const hook = renderHook(
    (activeWorkspace) =>
      useThreads({
        activeWorkspace,
        onWorkspaceConnected: vi.fn(),
        onDebug,
        threadTitleAutogenerationEnabled: true,
      }),
    { initialProps: workspace },
  );
  await act(async () => hook.result.current.setActiveThreadId("t"));
  return hook;
}
function show(items: ConversationItem[], onOpenThreadLink = vi.fn()) {
  return render(
    <Messages
      items={items}
      threadId="t"
      workspaceId="w"
      isThinking={false}
      openTargets={[]}
      selectedOpenAppId=""
      onOpenThreadLink={onOpenThreadLink}
    />,
  );
}
beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.mocked(subscribeAppServerEvents).mockImplementation((cb) => {
    receive = cb;
    return vi.fn();
  });
  vi.mocked(ipc.resumeThread).mockImplementation(async (_, id) => ({
    thread: { id, historyMode: "paginated", turns: [] },
  }));
  vi.mocked(ipc.listThreadTurns).mockResolvedValue({ data: [] });
  vi.mocked(ipc.listThreadItems).mockResolvedValue(page([]));
});
afterEach(cleanup);

describe("0.179.0 thread items", () => {
  it.each(["live", "paginated", "legacy"] as const)(
    "renders six safe rows in order via %s",
    async (mode) => {
      if (mode === "paginated")
        vi.mocked(ipc.listThreadItems).mockResolvedValueOnce(page(samples));
      if (mode === "legacy") {
        vi.mocked(ipc.resumeThread).mockResolvedValueOnce({
          thread: { id: "t", historyMode: "legacy" },
        });
        vi.mocked(ipc.listThreadTurns).mockResolvedValueOnce({
          data: [{ id: "turn", status: "completed", items: samples }],
        });
      }
      const { result } = await open();
      if (mode === "live")
        for (const item of samples) {
          itemEvent(item, "item/started");
          itemEvent(item);
          itemEvent(item);
        }
      const items = result.current.activeItems;
      expect(items.map((row) => [row.turnId, row.id])).toEqual(
        samples.map((row) => ["turn", row.id]),
      );
      const { container } = show(items);
      const rows = [...container.querySelectorAll(".tool-inline-row")];
      expect(rows).toHaveLength(6);
      [
        ["interacted", "/worker"],
        ["tools.inspect", "Succeeded", "all clear", "1 image", "1 audio"],
        ["Image generation", "completed"],
        ["Hook prompt", "1 fragment"],
        ["1234 ms"],
        ["read_data", "1 file", "1 encrypted"],
      ].forEach((parts, i) => {
        for (const part of parts) expect(rows[i].textContent).toContain(part);
      });
      expect(container.querySelector("img")?.src).toBe("data:image/png;base64," + png);
      expect(JSON.stringify([items, onDebug.mock.calls])).not.toContain(privateText);
      expect(JSON.stringify(onDebug.mock.calls)).not.toContain(png);
      expect(ipc.generateRunMetadata).not.toHaveBeenCalled();
      expect(ipc.readThread).not.toHaveBeenCalled();
      expect(result.current.threadParentById).toEqual({});
    },
  );
  it("does not change turn state for a wait or a hook, or retain unsafe results in debug", async () => {
    const { result } = await open();
    itemEvent(samples[3], "item/started");
    itemEvent(samples[4], "item/started");
    itemEvent(samples[5]);
    emit("item/tool/call", { arguments: privateText }, "w", 1);
    expect(JSON.stringify(onDebug.mock.calls)).not.toContain(privateText);
    expect(result.current.threadStatusById.t?.isProcessing).toBeFalsy();
    expect(result.current.activeItems).toHaveLength(3);
  });
});

it("updates running MCP progress", async () => {
  const { result } = await open();
  itemEvent({ type: "mcpToolCall", id: "m", status: "inProgress" }, "item/started");
  emit("item/mcpToolCall/progress", { ...target, itemId: "m", message: "halfway" });
  expect(result.current.activeItems[0]).toMatchObject({ progress: "halfway" });
});
it("routes only the read-only model snapshot", async () => {
  const { result } = await open();
  emit("thread/settings/updated", {
    threadId: "t",
    threadSettings: { model: "runtime", effort: null, cwd: privateText },
  });
  expect(result.current).toMatchObject({
    activeRuntimeSettings: { model: "runtime", effort: null },
  });
  expect(JSON.stringify(onDebug.mock.calls)).not.toContain(privateText);
});
it("rejects late older pages after a revert while retaining new live rows", async () => {
  vi.mocked(ipc.listThreadItems).mockResolvedValueOnce(page(samples, "old"));
  const { result } = await open();
  const late = pending(),
    fresh = pending();
  vi.mocked(ipc.listThreadItems)
    .mockReturnValueOnce(late.promise)
    .mockReturnValueOnce(fresh.promise);
  act(() => {
    void result.current.loadOlderMessages();
  });
  await act(async () => emit("thread/reverted", { threadId: "t" }));
  itemEvent({ id: "live", type: "agentMessage", text: "new" });
  await act(async () =>
    fresh.resolve(page([{ id: "kept", type: "agentMessage", text: "kept" }])),
  );
  await act(async () => late.resolve(page([{ id: "old", type: "agentMessage", text: "old" }])));
  expect(result.current.activeItems.map((i) => i.id)).toEqual(["kept", "live"]);
});

describe("safe item summaries", () => {
  it.each(["started", "interacted", "interrupted", "completed"])(
    "links only visible agents for %s",
    (kind) => {
      const items = historyPage("paginated", null, page([{ ...samples[0], kind }])).items;
      const link = vi.fn();
      const unknown = show(items, link);
      expect(unknown.container.textContent).toContain(kind);
      expect(unknown.queryByText("Worker")).toBeNull();
      unknown.unmount();
      const known = show(
        enrichConversationItemsWithThreads(items, [
          { id: "child", name: "Worker", updatedAt: 1 },
        ]),
        link,
      );
      fireEvent.click(known.getByText("Worker"));
      expect(link).toHaveBeenCalledWith("child", "w");
    },
  );
  it.each([
    [{ type: "sleep", durationMs: -1 }, "Waiting"],
    [{ type: "sleep", durationMs: "4" }, "Waiting"],
    [{ type: "sleep", durationMs: Infinity }, "Waiting"],
    [{ type: "sleep" }, "Waiting"],
    [{ type: "hookPrompt" }, "0 fragments"],
    [{ type: "dynamicToolCall", success: false, status: "failed", contentItems: null }, "Failed"],
    [{ type: "dynamicToolCall", contentItems: [] }, "No result"],
    [
      { type: "imageGeneration", status: "failed", failure: { type: "usageLimitExceeded" } },
      "Usage limit",
    ],
    [{ type: "imageGeneration", fileId: privateText }, "File reference"],
    [
      { type: "imageGeneration", result: "https://example.org/" + privateText },
      "Preview unavailable",
    ],
    [{ type: "imageGeneration", result: "data:image/svg+xml;base64,AAA" }, "Preview unavailable"],
    [{ type: "imageGeneration", result: png + "A".repeat(3_000_000) }, "too large"],
    [{ type: "functionCallOutput", output: privateText }, "Text"],
    [{ type: "functionCallOutput", output: [] }, "0 parts"],
  ] as const)("handles degraded %o", (fields, expected) => {
    const item = buildConversationItem({ id: "x", ...fields });
    expect(item).toMatchObject({ kind: "tool" });
    const view = show(item ? [item] : []);
    expect(view.container.textContent).toContain(expected);
    expect(view.container.querySelector("img")).toBeNull();
    expect(JSON.stringify(item)).not.toContain(privateText);
    expect(JSON.stringify(item).length).toBeLessThan(500);
  });
  it("ignores unknown records and preserves identical tool ids across turns and workspaces", async () => {
    const { result, rerender } = await open();
    itemEvent({ type: "unknown", id: "unknown" });
    itemEvent({ type: "sleep" });
    itemEvent(samples[4]);
    emit("item/completed", { ...target, turnId: "next", item: samples[4] });
    itemEvent(samples[5], "item/completed", "other");
    expect(result.current.activeItems.map((i) => i.turnId)).toEqual(["turn", "next"]);
    rerender({ ...workspace, id: "other" });
    vi.mocked(ipc.listThreadItems).mockResolvedValueOnce(page([samples[5]]));
    await act(async () => result.current.setActiveThreadId("t"));
    expect(result.current.activeItems.map((i) => i.id)).toEqual(["f"]);
  });
});

it("keeps same-id tool rows in separate turns across an overlapping page", async () => {
  vi.mocked(ipc.listThreadItems)
    .mockResolvedValueOnce(page(samples, "more"))
    .mockResolvedValueOnce({
      data: [...page(samples).data, { turnId: "earlier", item: samples[4] }],
    });
  const { result } = await open();
  await act(async () => {
    await result.current.loadOlderMessages();
  });
  for (const item of samples) itemEvent(item);
  expect(result.current.activeItems.map((i) => i.id)).toEqual([
    "e",
    "a",
    "b",
    "c",
    "d",
    "e",
    "f",
  ]);
});

describe("tool snapshots", () => {
  const mcp = { id: "m", type: "mcpToolCall", status: "inProgress", tool: "inspect" };
  const file = { id: "p", type: "fileChange", status: "inProgress", changes: [] };
  const update = (message: unknown, patch = {}, ws = "w", id?: number) =>
    emit("item/mcpToolCall/progress", { ...target, itemId: "m", message, ...patch }, ws, id);
  const change = (path: string) => ({ path, kind: { type: "add" }, diff: "+" + path });
  const patch = (changes: unknown, fields = {}) =>
    emit("item/fileChange/patchUpdated", { ...target, itemId: "p", changes, ...fields });
  it("isolates interleaved tools, replaces progress and patches, preserves deltas and final results", async () => {
    vi.mocked(ipc.listThreadItems).mockResolvedValueOnce(page([], "older"));
    const { result } = await open();
    const old = pending();
    vi.mocked(ipc.listThreadItems).mockReturnValueOnce(old.promise);
    act(() => {
      void result.current.loadOlderMessages();
    });
    itemEvent(mcp, "item/started");
    itemEvent(file, "item/started");
    itemEvent({ ...mcp, id: "other" }, "item/started");
    update("one");
    update("two");
    update("two");
    update("a".repeat(2000), { itemId: "other" });
    patch([change("a")]);
    emit("item/fileChange/outputDelta", { ...target, itemId: "p", delta: "log" });
    emit("turn/diff/updated", { ...target, diff: "whole turn" });
    patch([]);
    expect(result.current.activeItems[1]).toMatchObject({
      changes: [],
      output: "",
      fileOutput: "log",
    });
    patch([change("b")]);
    expect(result.current.activeItems[0]).toMatchObject({ progress: "two" });
    expect(result.current.activeItems[2]).toMatchObject({ progress: "a".repeat(500) });
    expect(result.current.activeItems[1]).toMatchObject({
      detail: "A b",
      output: "+b",
      fileOutput: "log",
    });
    const view = show(result.current.activeItems);
    expect(view.container.textContent).toContain("two");
    fireEvent.click(view.getByText("b"));
    expect(view.container.textContent).toContain("log");
    expect(view.container.textContent).toContain("+b");
    itemEvent({ ...file, status: "completed", changes: [change("final")] });
    itemEvent({ ...mcp, status: "failed", error: "failure" });
    update("late");
    patch([change("late")]);
    await act(async () => old.resolve(page([mcp, file])));
    expect(result.current.activeItems).toHaveLength(3);
    expect(result.current.activeItems[0]).toMatchObject({ status: "failed", output: "failure" });
    expect(result.current.activeItems[0]).not.toHaveProperty("progress", expect.any(String));
    expect(result.current.activeItems[1]).toMatchObject({ output: "+final", fileOutput: "log" });
    expect(result.current.turnDiffByThread.t).toBe("whole turn");
    expect(ipc.sendUserMessage).not.toHaveBeenCalled();
  });
  it("rejects requests, malformed parameters, unknown ids, mismatched kinds, turns and workspaces", async () => {
    const { result } = await open();
    itemEvent(mcp, "item/started");
    itemEvent(file, "item/started");
    update("ok");
    patch([change("ok")]);
    for (const fields of [
      { turnId: "" },
      { turnId: "another" },
      { threadId: 4 },
      { itemId: "absent" },
    ]) {
      update("bad", fields);
      patch([], fields);
    }
    update("bad", { itemId: "p" });
    patch([], { itemId: "m" });
    patch([{ path: "wrong", kind: {}, diff: false }]);
    patch(null);
    update("bad", {}, "other");
    update("bad", {}, "w", 0);
    update({});
    update(" ");
    expect(result.current.activeItems).toHaveLength(2);
    expect(result.current.activeItems[0]).toMatchObject({ progress: "ok" });
    expect(result.current.activeItems[1]).toMatchObject({ output: "+ok" });
    expect(result.current.threadsByWorkspace.other).toBeUndefined();
    emit("turn/completed", { threadId: "t", turn: { id: "turn", status: "interrupted" } });
    update("late");
    patch([]);
    expect(result.current.activeItems[0]).not.toHaveProperty("progress", expect.any(String));
    expect(result.current.activeItems[1]).toMatchObject({ output: "+ok" });
  });
  it("does not regress completed items on late starts or stale refresh", async () => {
    const { result } = await open();
    itemEvent({ ...mcp, status: "completed", result: "final" });
    itemEvent(mcp, "item/started");
    update("late");
    vi.mocked(ipc.listThreadItems).mockResolvedValueOnce(page([mcp]));
    await act(async () => {
      await result.current.refreshThread("w", "t");
    });
    expect(result.current.activeItems).toMatchObject([{ status: "completed", output: "final" }]);
  });
});

describe("runtime notifications", () => {
  it("keeps global warnings concise, deduplicates shared deliveries and resets on reconnect", async () => {
    await open();
    const toast = vi.fn();
    const unsubscribe = subscribeErrorToasts(toast);
    try {
      for (const ws of ["w", "other"]) {
        emit("warning", { threadId: null, message: "Careful" }, ws);
        emit(
          "configWarning",
          { summary: "Bad option", details: privateText, path: privateText },
          ws,
        );
        emit("deprecationNotice", { summary: "Deprecated", details: privateText }, ws);
        for (const method of ["warning", "configWarning", "deprecationNotice"]) {
          emit(method, { message: {}, summary: [] }, ws);
          emit(method, { message: "request", summary: "request" }, ws, 0);
        }
      }
      emit("warning", { threadId: 123, message: "invalid" });
      expect(toast.mock.calls.map(([entry]) => entry.message)).toEqual([
        "Careful",
        "Bad option",
        "Deprecated",
      ]);
      expect(JSON.stringify([toast.mock.calls, onDebug.mock.calls])).not.toContain(privateText);
      emit("codex/disconnected", {});
      emit("codex/connected", {});
      emit("warning", { message: "Careful" });
      expect(toast).toHaveBeenCalledTimes(4);
    } finally {
      unsubscribe();
    }
  });

  it("scopes notices by workspace, thread and turn without applying choices or responding", async () => {
    const { result, rerender } = await open();
    const toast = vi.fn();
    const unsubscribe = subscribeErrorToasts(toast);
    const route = {
      ...target,
      fromModel: "chosen",
      toModel: "fallback",
      reason: "highRiskCyberActivity",
    };
    try {
      emit("model/rerouted", { ...route, turnId: "" });
      emit("model/rerouted", { ...route, fromModel: {} });
      emit("warning", { threadId: "background", message: "Background warning" });
      emit("warning", { threadId: "t", message: "Other warning" }, "other");
      emit(
        "thread/settings/updated",
        { threadId: "t", threadSettings: { model: "other" } },
        "other",
      );
      expect(result.current).toMatchObject({ activeNotices: [] });
      emit("warning", { threadId: "t", message: "Local warning" });
      emit("model/rerouted", route);
      emit("model/rerouted", route);
      emit("model/rerouted", { ...route, turnId: "next", reason: privateText });
      emit("thread/settings/updated", {
        threadId: "t",
        threadSettings: { model: "session", effort: "high", cwd: privateText },
      });
      emit("thread/settings/updated", {
        threadId: "t",
        threadSettings: { model: {}, effort: 2 },
      });
      const current = result.current;
      expect(current.activeNotices).toHaveLength(3);
      expect(current.activeRuntimeSettings).toEqual({ model: "session", effort: "high" });
      const view = render(
        <Messages
          items={[]}
          threadId="t"
          isThinking={false}
          openTargets={[]}
          selectedOpenAppId=""
          notices={current.activeNotices}
          runtimeSettings={current.activeRuntimeSettings}
        />,
      );
      const body = view.container.textContent;
      for (const text of [
        "Local warning",
        "chosen",
        "fallback",
        "cyber",
        "next",
        "session",
        "high",
      ])
        expect(body).toContain(text);
      for (const text of [privateText, "Background warning", "Other warning"])
        expect(body).not.toContain(text);
      expect(toast).not.toHaveBeenCalled();
      await act(async () => result.current.setActiveThreadId("background"));
      expect(JSON.stringify(result.current.activeNotices)).toContain("Background warning");
      rerender({ ...workspace, id: "other" });
      await act(async () => result.current.setActiveThreadId("t"));
      expect(JSON.stringify(result.current.activeNotices)).toContain("Other warning");
      expect(result.current.activeRuntimeSettings).toEqual({ model: "other" });
      emit("codex/disconnected", {}, "other");
      expect(result.current.activeRuntimeSettings).toBeUndefined();
      expect(result.current.activeNotices).toEqual([]);
      expect(ipc.updateAppSettings).not.toHaveBeenCalled();
      expect(ipc.sendUserMessage).not.toHaveBeenCalled();
      expect(ipc.steerTurn).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });
  it("distinguishes absent, explicit and cleared effort even when an older resume finishes", async () => {
    const { result } = await open();
    const late = pending();
    vi.mocked(ipc.resumeThread).mockReturnValueOnce(late.promise);
    act(() => {
      void result.current.refreshThread("w", "t");
    });
    const update = (settings: object) =>
      emit("thread/settings/updated", { threadId: "t", threadSettings: settings });
    update({ model: "live" });
    expect(result.current.activeRuntimeSettings?.effort).toBeUndefined();
    update({ model: "live", effort: "medium" });
    expect(result.current.activeRuntimeSettings?.effort).toBe("medium");
    update({ model: "live", effort: null });
    await act(async () =>
      late.resolve({ thread: { id: "t", historyMode: "paginated" }, model: "old" }),
    );
    expect(result.current.activeRuntimeSettings).toEqual({ model: "live", effort: null });
  });
});

describe("external history changes", () => {
  const msg = (id: string) => ({ type: "agentMessage", id, text: id });
  const summaries = ["t", "child", "peer"].map((id) => ({
    id,
    cwd: workspace.path,
    preview: id,
    updatedAt: 10,
    parentThreadId: id === "child" ? "t" : null,
  }));
  it("deletes a parent during list and page reads without resurrecting rows, previews, links or pins", async () => {
    vi.mocked(ipc.listThreadItems).mockResolvedValueOnce(page([msg("removed")], "old"));
    const { result } = await open();
    vi.mocked(ipc.listThreads).mockResolvedValueOnce({ data: summaries });
    await act(async () => result.current.listThreadsForWorkspace(workspace));
    expect(result.current.threadParentById.child).toBe("t");
    act(() => {
      result.current.pinThread("w", "t");
    });
    emit("thread/settings/updated", { threadId: "t", threadSettings: { model: "live" } });
    emit("turn/started", { threadId: "t", turn: { id: "turn" } });
    const old = pending(),
      list = pending();
    vi.mocked(ipc.listThreads).mockReturnValueOnce(list.promise);
    vi.mocked(ipc.listThreadItems).mockReturnValueOnce(old.promise);
    await act(async () => {
      void result.current.loadOlderMessages();
      void result.current.listThreadsForWorkspace(workspace);
    });
    expect(ipc.listThreads).toHaveBeenCalledTimes(2);
    expect(ipc.listThreadItems).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 2; i++) emit("thread/deleted", { threadId: "t" });
    await act(async () => {
      list.resolve({ data: summaries });
      old.resolve(page([msg("late")]));
      itemEvent(msg("late"));
      emit("thread/started", { thread: { id: "t" } });
      emit("turn/started", { threadId: "t", turn: { id: "z" } });
      emit("item/commandExecution/requestApproval", target, "w", 5);
    });
    expect(result.current.threadsByWorkspace.w.map((t) => t.id)).toEqual(["child", "peer"]);
    expect(result.current.threadParentById.child).toBeUndefined();
    expect(result.current.activeThreadId).toBeNull();
    expect(result.current.activeRuntimeSettings).toBeUndefined();
    expect(result.current.threadStatusById.t).toBeUndefined();
    expect(result.current.activeTurnIdByThread.t).toBeUndefined();
    expect(result.current.lastAgentMessageByThread.t).toBeUndefined();
    expect(result.current.approvals).toEqual([]);
    expect(result.current.hasLocalThreadSnapshot("t")).toBe(false);
    expect(result.current.isThreadPinned("w", "t")).toBe(false);
    expect(ipc.archiveThread).not.toHaveBeenCalled();
    expect(ipc.sendUserMessage).not.toHaveBeenCalled();
  });
  it.each(["thread/reverted", "thread/deleted"])(
    "clears only matching requests on %s",
    async (method) => {
      const { result } = await open();
      for (const ws of ["w", "other"]) {
        emit("item/commandExecution/requestApproval", target, ws, 0);
        emit(
          "item/tool/requestUserInput",
          { ...target, itemId: "i", questions: [{ id: "q", question: "ok?" }] },
          ws,
          1,
        );
      }
      const old = result.current.approvals[0];
      expect(result.current.userInputRequests).toHaveLength(2);
      emit(method, { threadId: 123 });
      emit(method, { threadId: "t" }, "w", 0);
      expect(result.current.approvals).toHaveLength(2);
      await act(async () => emit(method, { threadId: "t" }));
      await act(async () => result.current.handleApprovalDecision(old, "accept"));
      expect(result.current.approvals.map((a) => a.workspace_id)).toEqual(["other"]);
      expect(result.current.userInputRequests.map((a) => a.workspace_id)).toEqual(["other"]);
      expect(ipc.respondToServerRequest).not.toHaveBeenCalled();
      expect(ipc.respondToUserInputRequest).not.toHaveBeenCalled();
      expect(ipc.sendUserMessage).not.toHaveBeenCalled();
    },
  );
  it("drops revoked local and in-flight turns, shows retry without an old cursor, accepts empty history", async () => {
    vi.mocked(ipc.listThreadItems).mockResolvedValueOnce(page([msg("removed")], "invalid"));
    const { result } = await open();
    emit("turn/started", { threadId: "t", turn: { id: "turn" } });
    itemEvent(msg("live-before"));
    emit("item/completed", { threadId: "t", item: msg("local") });
    vi.mocked(ipc.listThreadItems).mockRejectedValueOnce(new Error("offline"));
    await act(async () => emit("thread/reverted", { threadId: "t" }));
    expect(result.current.activeHistory).toMatchObject({ error: "initial", nextCursor: null });
    expect(result.current.activeItems).toEqual([]);
    expect(result.current.lastAgentMessageByThread.t).toBeUndefined();
    await act(async () => {
      await result.current.loadOlderMessages();
    });
    expect(result.current.activeHistory?.error).toBeUndefined();
    expect(result.current.activeItems).toEqual([]);
    expect(ipc.listThreadItems).toHaveBeenCalledTimes(3);
    expect(ipc.listThreadItems).toHaveBeenLastCalledWith("w", "t", null);
  });
  it("defers background reload and keeps same-id workspace data isolated", async () => {
    vi.mocked(ipc.listThreadItems).mockResolvedValueOnce(page([msg("first")]));
    const { result, rerender } = await open();
    const other = { ...workspace, id: "other" };
    rerender(other);
    vi.mocked(ipc.listThreadItems).mockResolvedValueOnce(page([msg("second")]));
    await act(async () => result.current.setActiveThreadId("t"));
    emit("turn/started", { threadId: "t", turn: { id: "busy" } }, "other");
    emit(
      "thread/settings/updated",
      { threadId: "t", threadSettings: { model: "second" } },
      "other",
    );
    emit("thread/reverted", { threadId: "t" });
    expect(ipc.listThreadItems).toHaveBeenCalledTimes(2);
    expect(result.current.activeItems[0].id).toBe("second");
    expect(result.current.activeTurnIdByThread.t).toBe("busy");
    vi.mocked(ipc.listThreadItems).mockResolvedValueOnce(page([msg("fresh")]));
    await act(async () => rerender(workspace));
    expect(result.current.activeItems.map((i) => i.id)).toEqual(["fresh"]);
    emit("thread/deleted", { threadId: "t" });
    rerender(other);
    expect(result.current.activeItems[0].id).toBe("second");
    expect(result.current.activeRuntimeSettings).toEqual({ model: "second" });
    expect(result.current.activeTurnIdByThread.t).toBe("busy");
    expect(result.current.threadStatusById.t?.isProcessing).toBe(true);
  });
  it("refreshes inactive threads only when selected, including duplicate and empty reverts", async () => {
    const { result } = await open();
    await act(async () => result.current.setActiveThreadId("peer"));
    emit("thread/reverted", { threadId: "t" });
    emit("thread/reverted", { threadId: "t" });
    expect(ipc.listThreadItems).toHaveBeenCalledTimes(2);
    await act(async () => result.current.setActiveThreadId("t"));
    expect(ipc.listThreadItems).toHaveBeenCalledTimes(3);
    expect(result.current.activeItems).toEqual([]);
  });
});

describe("in-flight notifications and responses", () => {
  it("keeps the turn target and send errors in the requested workspace for matching thread ids", async () => {
    const other = { ...workspace, id: "other" };
    const { result, rerender } = renderHook(
      (activeWorkspace) =>
        useThreads({ activeWorkspace, onWorkspaceConnected: vi.fn(), steerEnabled: true }),
      { initialProps: workspace },
    );
    await act(async () => result.current.setActiveThreadId("t"));
    emit("turn/started", { threadId: "t", turn: { id: "first" } });
    rerender(other);
    await act(async () => result.current.setActiveThreadId("t"));
    emit("turn/started", { threadId: "t", turn: { id: "second" } }, "other");
    vi.mocked(ipc.steerTurn).mockResolvedValueOnce({ result: { turnId: "first" } });
    await act(async () => {
      await result.current.sendUserMessageToThread(workspace, "t", "follow up");
    });
    expect(vi.mocked(ipc.steerTurn).mock.calls[0].slice(0, 3)).toEqual(["w", "t", "first"]);
    vi.mocked(ipc.steerTurn).mockResolvedValueOnce({ error: { message: "second only" } });
    await act(async () => {
      await result.current.sendUserMessage("another");
    });
    expect(result.current.activeItems).toMatchObject([
      { text: expect.stringContaining("second only") },
    ]);
    rerender(workspace);
    expect(result.current.activeItems).toEqual([]);
  });
  it("keeps the pending model choice, protects nested item data and ignores a late start response after deletion", async () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        onDebug,
        model: "chosen",
        effort: "high",
      }),
    );
    await act(async () => result.current.setActiveThreadId("t"));
    emit("thread/settings/updated", {
      threadId: "t",
      threadSettings: { model: "runtime", effort: null },
    });
    emit("model/rerouted", {
      ...target,
      fromModel: "old",
      toModel: "fallback",
      reason: "unknown",
    });
    expect(ipc.sendUserMessage).not.toHaveBeenCalled();
    const response = pending();
    vi.mocked(ipc.sendUserMessage).mockReturnValueOnce(response.promise);
    await act(async () => {
      void result.current.sendUserMessage("test");
    });
    expect(ipc.sendUserMessage).toHaveBeenCalledWith(
      "w",
      "t",
      "test",
      expect.objectContaining({ model: "chosen", effort: "high" }),
    );
    emit("thread/deleted", { threadId: "t" });
    await act(async () => response.resolve({ turn: { id: "stale", items: samples } }));
    expect(result.current.activeTurnIdByThread.t).toBeUndefined();
    expect(JSON.stringify(onDebug.mock.calls)).not.toContain(privateText);
  });
  it("does not send after a reset overtakes preflight", async () => {
    const preflight = pending();
    const ensure = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs: ensure,
      }),
    );
    await act(async () => result.current.setActiveThreadId("t"));
    ensure.mockReturnValueOnce(preflight.promise);
    await act(async () => {
      void result.current.sendUserMessage("queued");
    });
    await act(async () => emit("thread/reverted", { threadId: "t" }));
    await act(async () => preflight.resolve(undefined));
    expect(ipc.sendUserMessage).not.toHaveBeenCalled();
  });
  it("does not keep raw list responses or malformed event lines in debug history", async () => {
    const { result } = await open();
    vi.mocked(ipc.listThreads).mockResolvedValueOnce({
      data: [{ id: "t", cwd: workspace.path, turns: [{ items: samples }] }],
    });
    await act(async () => result.current.listThreadsForWorkspace(workspace));
    emit("codex/parseError", { raw: privateText });
    expect(JSON.stringify(onDebug.mock.calls)).not.toContain(privateText);
  });
  it("keeps a final history snapshot over live progress and stops following while reading", async () => {
    const { result } = await open();
    const mcp = { id: "m", type: "mcpToolCall", status: "inProgress", tool: "inspect" };
    itemEvent(mcp, "item/started");
    const late = pending();
    vi.mocked(ipc.listThreadItems).mockReturnValueOnce(late.promise);
    await act(async () => {
      void result.current.refreshThread("w", "t");
    });
    const view = show(result.current.activeItems);
    const node = view.container.querySelector<HTMLElement>(".messages")!;
    Object.defineProperties(node, {
      scrollHeight: { value: 1400 },
      clientHeight: { value: 400 },
    });
    node.scrollTop = 180;
    fireEvent.scroll(node);
    emit("item/mcpToolCall/progress", { ...target, itemId: "m", message: "busy" });
    view.rerender(
      <Messages
        items={result.current.activeItems}
        threadId="t"
        workspaceId="w"
        isThinking={false}
        openTargets={[]}
        selectedOpenAppId=""
      />,
    );
    expect(view.container.textContent).toContain("busy");
    expect(node.scrollTop).toBe(180);
    await act(async () => late.resolve(page([{ ...mcp, status: "completed", result: "done" }])));
    expect(result.current.activeItems).toMatchObject([{ status: "completed", output: "done" }]);
  });
  it("rejects tool starts arriving after completion, even with missing completion status", async () => {
    const { result } = await open();
    const mcp = { id: "m", type: "mcpToolCall", tool: "inspect" };
    itemEvent({ ...mcp, result: "done" });
    itemEvent({ ...mcp, status: "inProgress" }, "item/started");
    emit("item/mcpToolCall/progress", { ...target, itemId: "m", message: "late" });
    expect(result.current.activeItems).toMatchObject([{ status: "completed", output: "done" }]);
    expect(result.current.threadStatusById.t.isProcessing).toBe(false);
  });
  it.each(["dynamicToolCall", "imageGeneration"])(
    "does not restart the thread on a late %s start",
    async (type) => {
      const { result } = await open();
      const item = { id: "tool", type, status: "completed" };
      itemEvent(item);
      itemEvent({ ...item, status: "inProgress" }, "item/started");
      expect(result.current.activeItems).toMatchObject([{ status: "completed" }]);
      expect(result.current.threadStatusById.t.isProcessing).toBe(false);
    },
  );
  it("keeps a tool started during refresh busy when an older idle page returns", async () => {
    const { result } = await open();
    const late = pending();
    vi.mocked(ipc.listThreadTurns).mockResolvedValueOnce({
      data: [{ id: "previous", status: "completed" }],
    });
    vi.mocked(ipc.listThreadItems).mockReturnValueOnce(late.promise);
    await act(async () => {
      void result.current.refreshThread("w", "t");
    });
    itemEvent({ id: "tool", type: "mcpToolCall", status: "inProgress" }, "item/started");
    expect(result.current.threadStatusById.t.isProcessing).toBe(true);
    await act(async () => late.resolve(page([])));
    expect(result.current.activeItems).toMatchObject([{ status: "inProgress" }]);
    expect(result.current.threadStatusById.t.isProcessing).toBe(true);
  });
});

it("rejects request-shaped notifications and stale runtime events until the workspace reconnects", async () => {
  const { result } = await open();
  emit("item/completed", { ...target, item: samples[0] }, "w", 0);
  emit("item/started", { ...target, item: samples[1] }, "w", 1);
  expect(result.current.activeItems).toEqual([]);
  emit("codex/disconnected", {});
  const settings = { threadId: "t", threadSettings: { model: "session" } };
  emit("thread/settings/updated", settings);
  expect(result.current.activeRuntimeSettings).toBeUndefined();
  emit("codex/connected", {});
  emit("thread/settings/updated", settings);
  expect(result.current.activeRuntimeSettings).toEqual({ model: "session" });
});

it("does not lose output deltas on an overlapping refresh or let a late patch overwrite an empty final diff", async () => {
  const { result } = await open();
  const file = { id: "p", type: "fileChange", status: "inProgress", changes: [] };
  itemEvent(file, "item/started");
  emit("item/fileChange/outputDelta", { ...target, itemId: "p", delta: "log" });
  vi.mocked(ipc.listThreadItems).mockResolvedValueOnce(page([file]));
  await act(async () => {
    await result.current.refreshThread("w", "t");
  });
  itemEvent({ ...file, status: "completed" });
  emit("item/fileChange/patchUpdated", {
    ...target,
    itemId: "p",
    changes: [{ path: "bad", kind: { type: "add" }, diff: "bad" }],
  });
  expect(result.current.activeItems).toMatchObject([
    { fileOutput: "log", changes: [], output: "" },
  ]);
});

it("ends progress immediately on a local interrupt and ignores a later progress event", async () => {
  const { result } = await open();
  emit("turn/started", { threadId: "t", turn: { id: "turn" } });
  itemEvent({ id: "m", type: "mcpToolCall", tool: "test", status: "inProgress" }, "item/started");
  const update = (message: string) =>
    emit("item/mcpToolCall/progress", { ...target, itemId: "m", message });
  update("working");
  await act(async () => result.current.interruptTurn());
  update("late");
  expect(result.current.activeItems[0]).toMatchObject({ status: "interrupted" });
  expect(result.current.activeItems[0]).not.toHaveProperty("progress", expect.any(String));
});

it("keeps inactive reverted summaries in place when an older sidebar response arrives", async () => {
  const { result } = await open();
  const summaries = ["t", "peer"].map((id) => ({
    id,
    cwd: workspace.path,
    preview: id,
    updatedAt: 10,
  }));
  vi.mocked(ipc.listThreads).mockResolvedValueOnce({ data: summaries });
  await act(async () => result.current.listThreadsForWorkspace(workspace));
  await act(async () => result.current.setActiveThreadId("peer"));
  const old = pending();
  vi.mocked(ipc.listThreads).mockReturnValueOnce(old.promise);
  await act(async () => {
    void result.current.listThreadsForWorkspace(workspace);
  });
  emit("thread/reverted", { threadId: "t" });
  await act(async () => old.resolve({ data: summaries }));
  expect(result.current.threadsByWorkspace.w.map((t) => t.id)).toEqual(["t", "peer"]);
  expect(result.current.lastAgentMessageByThread.t).toBeUndefined();
});

it("keeps runtime notices bounded and does not apply malformed updates", async () => {
  const { result } = await open();
  for (let i = 0; i < 12; ++i) emit("warning", { threadId: "t", message: "notice-" + i });
  expect(result.current.activeNotices).toHaveLength(8);
  expect(result.current.activeNotices[0]).toContain("notice-4");
  emit("thread/settings/updated", {
    threadId: "t",
    threadSettings: { model: "valid", effort: "low" },
  });
  emit("thread/settings/updated", { threadId: "t", threadSettings: { model: "bad", effort: 0 } });
  expect(result.current.activeRuntimeSettings).toEqual({ model: "valid", effort: "low" });
});

it("reports a rejected send after deletion as recoverable without creating an error row", async () => {
  const { result } = await open();
  const response = pending();
  vi.mocked(ipc.sendUserMessage).mockReturnValueOnce(response.promise);
  let send!: ReturnType<typeof result.current.sendUserMessage>;
  await act(async () => {
    send = result.current.sendUserMessage("unsent");
  });
  expect(ipc.sendUserMessage).toHaveBeenCalledTimes(1);
  emit("thread/deleted", { threadId: "t" });
  await act(async () => {
    response.resolve({ error: { message: "thread not found" } });
    expect(await send).toEqual({ status: "blocked", invalidated: true });
  });
  expect(result.current.activeItems).toEqual([]);
  expect(result.current.activeThreadId).toBeNull();
});
