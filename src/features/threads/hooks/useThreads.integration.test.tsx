// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceInfo } from "@/types";
import type { useAppServerEvents } from "@app/hooks/useAppServerEvents";
import { useThreadRows } from "@app/hooks/useThreadRows";
import {
  archiveThread,
  interruptTurn,
  listThreadTurns,
  listThreadItems,
  forkThread,
  listThreads,
  readThread,
  respondToServerRequest,
  respondToUserInputRequest,
  resumeThread,
  sendUserMessage as sendUserMessageService,
  setThreadName,
  startThread,
  startReview,
  steerTurn,
} from "@services/tauri";
import { STORAGE_KEY_DETACHED_REVIEW_LINKS } from "@threads/utils/threadStorage";
import { useQueuedSend } from "./useQueuedSend";
import { useThreads } from "./useThreads";

type AppServerHandlers = Parameters<typeof useAppServerEvents>[0];

let handlers: AppServerHandlers | null = null;

vi.mock("@app/hooks/useAppServerEvents", () => ({
  useAppServerEvents: (incoming: AppServerHandlers) => {
    handlers = incoming;
  },
}));

vi.mock("@services/tauri", () => ({
  respondToServerRequest: vi.fn(),
  respondToUserInputRequest: vi.fn(),
  rememberApprovalRule: vi.fn(),
  sendUserMessage: vi.fn(),
  steerTurn: vi.fn(),
  startReview: vi.fn(),
  startThread: vi.fn(),
  listThreadTurns: vi.fn(),
  listThreadItems: vi.fn(),
  forkThread: vi.fn(),
  listThreads: vi.fn(),
  resumeThread: vi.fn(),
  readThread: vi.fn(),
  archiveThread: vi.fn(),
  setThreadName: vi.fn(),
  getAccountRateLimits: vi.fn(),
  getAccountInfo: vi.fn(),
  interruptTurn: vi.fn(),
}));

const workspace: WorkspaceInfo = {
  id: "ws-1",
  name: "CodexMonitor",
  path: "/tmp/codex",
  connected: true,
  settings: { sidebarCollapsed: false },
};

describe("useThreads UX integration", () => {
  let now: number;
  let nowSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    handlers = null;
    localStorage.clear();
    vi.clearAllMocks();
    vi.mocked(resumeThread).mockReset();
    vi.mocked(listThreadTurns)
      .mockReset()
      .mockResolvedValue({ result: { data: [], nextCursor: null } });
    vi.mocked(listThreadItems)
      .mockReset()
      .mockResolvedValue({ result: { data: [], nextCursor: null } });
    now = 1000;
    nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now++);
  });

  afterEach(() => {
    nowSpy.mockRestore();
  });

  it("keeps file decisions independent of remembered commands", async () => {
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );
    const command = {
      workspace_id: "ws-1",
      request_id: 1,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "t", command: "git status" },
    };
    act(() => handlers?.onApprovalRequest?.(command));
    await act(async () => result.current.handleApprovalRemember(command, ["git", "status"]));
    const file = { ...command, request_id: 2, method: "item/fileChange/requestApproval" };
    act(() => handlers?.onApprovalRequest?.(file));
    expect(result.current.approvals).toEqual([file]);
    await act(async () => result.current.handleApprovalDecision(file, "decline"));
    await act(async () => {
      handlers?.onApprovalRequest?.({ ...command, request_id: 3 });
      handlers?.onApprovalRequest?.({ ...command, request_id: 3 });
    });
    expect(vi.mocked(respondToServerRequest).mock.calls).toEqual([
      ["ws-1", 1, "accept"],
      ["ws-1", 2, "decline"],
      ["ws-1", 3, "accept"],
    ]);
    expect(result.current.approvals).toEqual([]);
  });

  it("sends mixed answers once without storing secrets or logging IPC errors", async () => {
    const onDebug = vi.fn();
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        onDebug,
      }),
    );
    const secret = "fake-secret-sentinel-048";
    const request = {
      workspace_id: workspace.id,
      request_id: 0,
      params: {
        thread_id: "t",
        turn_id: "turn",
        item_id: "item",
        questions: [
          { id: "password", question: "Password", header: "", isSecret: true },
          { id: "name", question: "Name", header: "" },
        ],
      },
    };
    const response = { answers: { password: { answers: [secret] }, name: { answers: ["Alice"] } } };
    act(() => {
      result.current.setActiveThreadId("t");
      handlers?.onRequestUserInput?.(request);
    });
    handlers?.onAppServerEvent?.({
      workspace_id: workspace.id,
      message: {
        method: "item/tool/requestUserInput",
        id: 0,
        params: { ...request.params, ...response },
      },
    });
    const send = vi.mocked(respondToUserInputRequest);
    send.mockRejectedValueOnce(new Error(secret));
    await act(async () => {
      await Promise.all([1, 2].map(() => result.current.handleUserInputSubmit(request, response)));
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(result.current.userInputRequests[0]?.failed).toBe(true);
    await act(async () =>
      result.current.handleUserInputSubmit(result.current.userInputRequests[0], response),
    );
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledWith(workspace.id, 0, response.answers);
    expect(result.current.userInputRequests).toHaveLength(0);
    expect(JSON.stringify(result.current.activeItems)).toContain("Alice");
    expect(JSON.stringify([result.current, onDebug.mock.calls, localStorage])).not.toContain(
      secret,
    );
  });

  it("scopes requests, retries failures and ignores late completions", async () => {
    const { result, rerender } = renderHook(
      (connected) =>
        useThreads({ activeWorkspace: { ...workspace, connected }, onWorkspaceConnected: vi.fn() }),
      { initialProps: true },
    );
    const entry = { access: "write", path: { type: "path", path: "/tmp/example" } };
    const request = {
      workspace_id: "ws-1",
      request_id: 0,
      method: "item/permissions/requestApproval",
      params: {
        threadId: "t",
        permissions: {
          fileSystem: { entries: [entry], read: null, write: ["/tmp/other"] },
          extra: true,
        },
      },
    };
    const other = { ...request, workspace_id: "ws-2" };
    const input = {
      workspace_id: "ws-1",
      request_id: "0",
      params: { thread_id: "t", turn_id: "turn", item_id: "i", questions: [] },
    };
    act(() => {
      [request, request, other].forEach((r) => handlers?.onApprovalRequest?.(r));
      handlers?.onRequestUserInput?.(input);
      handlers?.onServerRequestResolved?.("ws-1", "wrong", 0);
    });
    expect(result.current.approvals).toHaveLength(2);
    const send = vi.mocked(respondToServerRequest);
    let finish!: () => void;
    send.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    await act(async () => {
      void result.current.handleApprovalDecision(request, "accept");
      await result.current.handleApprovalDecision(request, "decline");
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("ws-1", 0, {
      scope: "turn",
      permissions: { fileSystem: { entries: [entry], read: null, write: null } },
    });
    act(() => {
      handlers?.onServerRequestResolved?.("ws-1", "t", 0);
      handlers?.onApprovalRequest?.(request);
    });
    expect(result.current.approvals).toEqual([other]);
    expect(result.current.userInputRequests).toEqual([input]);
    await act(async () => finish());
    send.mockRejectedValueOnce(new Error("offline"));
    await act(async () => result.current.handleApprovalDecision(other, "decline"));
    expect(result.current.approvals).toHaveLength(1);
    await act(async () =>
      result.current.handleApprovalDecision(result.current.approvals[0], "decline"),
    );
    expect(send).toHaveBeenLastCalledWith("ws-2", 0, { scope: "turn", permissions: {} });
    expect(result.current.approvals).toHaveLength(0);
    rerender(false);
    expect(result.current.userInputRequests).toHaveLength(0);
  });

  function deferred() {
    let resolve!: (value: unknown) => void;
    const promise = new Promise<unknown>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  function message(id: string, text = id) {
    return { turnId: "turn", item: { type: "agentMessage", id, text } };
  }

  function page(ids: string[], nextCursor: string | null = null) {
    return {
      result: { data: ids.map((id) => message(id)), nextCursor, backwardsCursor: "wrong" },
    };
  }

  function mockHistory() {
    vi.mocked(resumeThread).mockImplementation(async (_ws, id) => ({
      result: {
        thread: { id, turns: [], historyMode: "paginated" },
        turnsBackwardsCursor: "turn-anchor",
        itemsBackwardsCursor: "item-anchor",
      },
    }));
    const hook = renderHook(
      (activeWorkspace) => useThreads({ activeWorkspace, onWorkspaceConnected: vi.fn() }),
      { initialProps: workspace },
    );
    const select = async (threadId: string) => {
      await act(async () => hook.result.current.setActiveThreadId(threadId));
    };
    return { ...hook, select };
  }

  it("limits first paint to 3 requests and deduplicates a busy thread's older page", async () => {
    const { result, select } = mockHistory();
    vi.mocked(listThreadTurns).mockResolvedValueOnce({
      result: {
        data: [{ id: "busy", status: "inProgress", items: [], itemsView: "notLoaded" }],
      },
    });
    vi.mocked(listThreadItems).mockResolvedValueOnce(page(["c", "b"], "older"));
    await select("t");
    expect(resumeThread).toHaveBeenCalledTimes(1);
    expect(listThreadTurns).toHaveBeenCalledExactlyOnceWith(
      "ws-1",
      "t",
      "turn-anchor",
      "notLoaded",
    );
    expect(listThreadItems).toHaveBeenCalledExactlyOnceWith("ws-1", "t", "item-anchor");
    expect(result.current.activeTurnIdByThread.t).toBe("busy");
    const response = deferred();
    vi.mocked(listThreadItems).mockReturnValueOnce(response.promise);
    await act(async () => {
      void result.current.loadOlderMessages();
      void result.current.loadOlderMessages();
      handlers?.onAgentMessageDelta?.({
        workspaceId: "ws-1",
        threadId: "t",
        itemId: "d",
        delta: "live",
      });
    });
    expect(listThreadItems).toHaveBeenCalledTimes(2);
    expect(listThreadItems).toHaveBeenLastCalledWith("ws-1", "t", "older");
    await act(async () => response.resolve(page(["b", "a"])));
    expect(result.current.activeItems.map((item) => item.id)).toEqual(["a", "b", "c", "d"]);
    expect(result.current.activeTurnIdByThread.t).toBe("busy");
    await act(async () => {
      await result.current.interruptTurn();
    });
    expect(interruptTurn).toHaveBeenCalledWith("ws-1", "t", "busy");
  });

  it("keeps rows and the failed cursor, discards stale pages and honors live completions on refresh", async () => {
    const { result, select } = mockHistory();
    vi.mocked(listThreadItems)
      .mockResolvedValueOnce(page(["b", "a"], "older"))
      .mockResolvedValueOnce({ error: { code: 401 } });
    await select("t");
    await act(async () => {
      await result.current.loadOlderMessages();
    });
    expect(result.current.activeHistory).toMatchObject({
      error: "older",
      nextCursor: "older",
    });
    const old = deferred();
    const fresh = deferred();
    vi.mocked(listThreadItems)
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(fresh.promise);
    await act(async () => {
      void result.current.loadOlderMessages();
    });
    expect(listThreadItems).toHaveBeenLastCalledWith("ws-1", "t", "older");
    await act(async () => {
      void result.current.refreshThread("ws-1", "t");
    });
    expect(result.current.activeItems.map((i) => i.id)).toEqual(["a", "b"]);
    await act(async () => {
      handlers?.onTurnStarted?.("ws-1", "t", "current");
      handlers?.onAgentMessageCompleted?.({
        workspaceId: "ws-1",
        threadId: "t",
        itemId: "live",
        text: "done",
      });
      fresh.resolve(page(["live", "new"], "newer-cursor"));
    });
    await act(async () => old.resolve(page(["wrong"])));
    expect(result.current.activeItems.map((i) => i.id)).toEqual(["new", "live"]);
    expect(result.current.activeItems[1]).toMatchObject({ text: "done" });
    expect(result.current.activeTurnIdByThread.t).toBe("current");
    expect(result.current.activeHistory?.nextCursor).toBe("newer-cursor");
    vi.mocked(listThreadItems).mockRejectedValueOnce(new Error("timeout"));
    await act(async () => {
      await result.current.refreshThread("ws-1", "t");
    });
    expect(result.current.activeHistory?.error).toBe("initial");
    expect(result.current.activeItems.map((i) => i.id)).toEqual(["new", "live"]);
    vi.mocked(listThreadItems).mockResolvedValueOnce(page([]));
    await act(async () => {
      await result.current.loadOlderMessages();
    });
    expect(result.current.activeHistory?.error).toBeUndefined();
    expect(result.current.activeItems).toEqual([]);
  });

  it("discards delayed selection, disconnect and archive responses across workspace switches", async () => {
    const { result, select, rerender } = mockHistory();
    const late = deferred();
    vi.mocked(listThreadItems)
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(page(["b"]))
      .mockResolvedValueOnce(page(["a"], "old"));
    await select("A");
    await select("B");
    expect(result.current.activeItems[0].id).toBe("b");
    await select("A");
    await act(async () => late.resolve(page(["stale"])));
    expect(result.current.activeItems[0].id).toBe("a");
    const pending = deferred();
    vi.mocked(listThreadItems)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(page(["other"]));
    await act(async () => {
      void result.current.loadOlderMessages();
    });
    rerender({ ...workspace, id: "ws-2" });
    await select("C");
    await act(async () => pending.resolve(page(["wrong"])));
    expect(result.current.activeItems.map((i) => i.id)).toEqual(["other"]);
    await act(async () => rerender(workspace));
    expect(result.current.activeItems.map((i) => i.id)).toEqual(["a"]);
    const lost = deferred();
    vi.mocked(listThreadItems)
      .mockReturnValueOnce(lost.promise)
      .mockResolvedValueOnce(page(["reconnected"], "x"));
    await act(async () => {
      void result.current.loadOlderMessages();
    });
    act(() => handlers?.onRequestsInvalidated?.("ws-1"));
    await act(async () => {
      await result.current.loadOlderMessages();
    });
    await act(async () => lost.resolve(page(["lost"])));
    expect(result.current.activeItems.map((i) => i.id)).toEqual(["reconnected"]);
    const archived = deferred();
    vi.mocked(listThreadItems).mockReturnValueOnce(archived.promise);
    await act(async () => {
      void result.current.refreshThread("ws-1", "A");
    });
    act(() => handlers?.onThreadArchived?.("ws-1", "A"));
    await act(async () => archived.resolve(page(["archived"])));
    expect(result.current.threadsByWorkspace["ws-1"].some((t) => t.id === "A")).toBe(false);
  });

  it("isolates history and live rows for the same thread ID in different workspaces", async () => {
    const { result, select, rerender } = mockHistory();
    vi.mocked(listThreadItems)
      .mockResolvedValueOnce(page(["first"], "first-cursor"))
      .mockResolvedValueOnce(page(["second"], "second-cursor"));
    await select("shared");
    rerender({ ...workspace, id: "ws-2" });
    await select("shared");
    expect(result.current.activeItems.map((i) => i.id)).toEqual(["second"]);
    expect(result.current.activeHistory?.nextCursor).toBe("second-cursor");
    act(() =>
      handlers?.onAgentMessageCompleted?.({
        workspaceId: "ws-1",
        threadId: "shared",
        itemId: "from-first",
        text: "live",
      }),
    );
    expect(result.current.activeItems.map((i) => i.id)).toEqual(["second"]);
    await act(async () => rerender(workspace));
    expect(result.current.activeHistory?.nextCursor).toBe("first-cursor");
    expect(result.current.activeItems.map((i) => i.id)).toEqual(["first", "from-first"]);
  });

  it("sticks to legacy after unsupported items and retries an interrupted first read", async () => {
    const { result, select } = mockHistory();
    vi.mocked(listThreadItems).mockResolvedValueOnce({ error: { code: -32601 } });
    vi.mocked(listThreadTurns)
      .mockResolvedValueOnce({ result: { data: [] } })
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({
        result: { data: [{ id: "2", items: [message("b").item] }], nextCursor: "older-turn" },
      })
      .mockResolvedValueOnce({ result: { data: [{ id: "1", items: [message("a").item] }] } });
    await select("legacy");
    expect(result.current.activeHistory?.error).toBe("initial");
    await act(async () => {
      await result.current.loadOlderMessages();
    });
    await act(async () => {
      await result.current.loadOlderMessages();
    });
    expect(listThreadItems).toHaveBeenCalledTimes(1);
    expect(listThreadTurns).toHaveBeenLastCalledWith("ws-1", "legacy", "older-turn", "full");
    expect(result.current.activeItems.map((i) => i.id)).toEqual(["a", "b"]);
  });

  it("stops after 200 and rebuilds a fresh cursor chain when switching to unlimited", async () => {
    vi.mocked(resumeThread).mockResolvedValue({ result: { thread: { id: "t", turns: [] } } });
    const { result, rerender } = renderHook(
      (limit: number | null) =>
        useThreads({
          activeWorkspace: workspace,
          onWorkspaceConnected: vi.fn(),
          chatHistoryScrollbackItems: limit,
        }),
      { initialProps: 200 as number | null },
    );
    const ids = Array.from({ length: 269 }, (_, n) => String(269 - n));
    vi.mocked(listThreadItems).mockImplementation(async (_ws, _id, cursor) => {
      const start = cursor ? Number(cursor) : 0;
      return page(
        ids.slice(start, start + 50),
        start + 50 < ids.length ? String(start + 50) : null,
      );
    });
    await act(async () => result.current.setActiveThreadId("t"));
    expect(listThreadItems).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 6; i++)
      await act(async () => {
        await result.current.loadOlderMessages();
      });
    expect(listThreadItems).toHaveBeenCalledTimes(4);
    expect(result.current.activeHistory?.limited).toBe(true);
    expect(result.current.activeItems.map((i) => i.id)).toEqual(ids.slice(0, 200).reverse());
    rerender(null);
    for (let i = 0; i < 7; i++)
      await act(async () => {
        await result.current.loadOlderMessages();
      });
    expect(listThreadItems).toHaveBeenCalledTimes(10);
    expect(result.current.activeItems.map((i) => i.id)).toEqual([...ids].reverse());
    expect(result.current.activeHistory?.limited).toBe(false);
  });

  it("does not query a fresh, unmaterialized thread before its first prompt", async () => {
    const { result, select } = mockHistory();
    vi.mocked(startThread).mockResolvedValueOnce({
      result: { thread: { id: "fresh", turns: [] } },
    });
    vi.mocked(sendUserMessageService).mockResolvedValueOnce({
      result: { turn: { id: "turn" } },
    });
    await act(async () => {
      await result.current.startThread();
    });
    await select("fresh");
    await act(async () => {
      await result.current.sendUserMessage("first");
    });
    expect(sendUserMessageService).toHaveBeenCalledTimes(1);
    expect(resumeThread).not.toHaveBeenCalled();
    expect(listThreadTurns).not.toHaveBeenCalled();
    expect(listThreadItems).not.toHaveBeenCalled();
  });

  it("keeps a live turn interruptible if a delta arrives before initial headers", async () => {
    const { result, select } = mockHistory();
    const body = deferred();
    vi.mocked(listThreadItems).mockReturnValueOnce(body.promise);
    vi.mocked(listThreadTurns).mockResolvedValueOnce({
      result: { data: [{ id: "busy", status: "inProgress" }] },
    });
    await select("t");
    await act(async () => {
      handlers?.onAgentMessageDelta?.({
        workspaceId: "ws-1",
        threadId: "t",
        turnId: "busy",
        itemId: "live",
        delta: " world",
      });
      body.resolve({
        result: { data: [{ turnId: "busy", item: message("live", "hello").item }] },
      });
    });
    expect(result.current.activeTurnIdByThread.t).toBe("busy");
    expect(result.current.activeItems[0]).toMatchObject({
      turnId: "busy",
      text: "hello world",
    });
  });

  it("invalidates reads on close and cannot resurrect a hidden thread", async () => {
    const { result, select } = mockHistory();
    const late = deferred();
    vi.mocked(listThreadItems)
      .mockResolvedValueOnce(page(["current"], "a"))
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(page(["resumed"], "b"));
    await select("t");
    await act(async () => {
      void result.current.loadOlderMessages();
    });
    act(() => handlers?.onThreadClosed?.("ws-1", "t"));
    await act(async () => late.resolve(page(["stale"])));
    expect(result.current.activeItems.map((i) => i.id)).toEqual(["current"]);
    await select("t");
    expect(result.current.activeItems.map((i) => i.id)).toEqual(["resumed"]);
    act(() => result.current.resetWorkspaceThreads("ws-1"));
    expect(result.current.activeHistory?.restart).toBe(true);
    const hidden = deferred();
    vi.mocked(resumeThread).mockReturnValueOnce(hidden.promise);
    await act(async () => {
      void result.current.loadOlderMessages();
    });
    act(() => handlers?.onBackgroundThreadAction?.("ws-1", "t", "hide"));
    await act(async () => hidden.resolve({ result: { thread: { id: "t", turns: [] } } }));
    expect(result.current.threadsByWorkspace["ws-1"].some((t) => t.id === "t")).toBe(false);
    expect(listThreadItems).toHaveBeenCalledTimes(3);
  });

  it("hydrates a fork from its own newest page and only retries the child", async () => {
    const { result } = mockHistory();
    vi.mocked(forkThread).mockResolvedValue({
      result: { thread: { id: "child", turns: [] } },
    });
    vi.mocked(listThreadItems)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(page(["forked"]));
    await act(async () => {
      await result.current.forkThreadForWorkspace("ws-1", "parent");
    });
    expect(result.current.activeThreadId).toBe("child");
    expect(result.current.activeHistory?.error).toBe("initial");
    expect(listThreadItems).toHaveBeenCalledWith("ws-1", "child", null);
    expect(resumeThread).not.toHaveBeenCalled();
    await act(async () => {
      await result.current.loadOlderMessages();
    });
    expect(forkThread).toHaveBeenCalledTimes(1);
    expect(resumeThread).toHaveBeenCalledExactlyOnceWith("ws-1", "child");
    expect(result.current.activeItems[0].id).toBe("forked");
  });

  it("resumes selected threads when no local items exist", async () => {
    vi.mocked(listThreadTurns).mockResolvedValueOnce({ result: { data: [
            {
              items: [
                {
                  type: "userMessage",
                  id: "server-user-1",
                  content: [{ type: "text", text: "Hello" }],
                },
                {
                  type: "agentMessage",
                  id: "assistant-1",
                  text: "Hello world",
                },
                {
                  type: "enteredReviewMode",
                  id: "review-1",
                },
              ],
            },
          ] } });
    vi.mocked(resumeThread).mockResolvedValue({
      result: {
        thread: {
          id: "thread-2",
          preview: "Remote preview",
          updated_at: 9999,
          historyMode: "legacy",
          turns: [],
        },
      },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    expect(handlers).not.toBeNull();

    act(() => {
      result.current.setActiveThreadId("thread-2");
    });

    await waitFor(() => {
      expect(vi.mocked(resumeThread)).toHaveBeenCalledWith("ws-1", "thread-2");
    });

    await waitFor(() => {
      expect(result.current.threadStatusById["thread-2"]?.isReviewing).toBe(true);
    });

    const activeItems = result.current.activeItems;
    const assistantMerged = activeItems.find(
      (item) =>
        item.kind === "message" &&
        item.role === "assistant" &&
        item.id === "assistant-1",
    );
    expect(assistantMerged?.kind).toBe("message");
    if (assistantMerged?.kind === "message") {
      expect(assistantMerged.text).toBe("Hello world");
    }
  });

  it("applies runtime codex args before start and selection resume", async () => {
    const ensureWorkspaceRuntimeCodexArgs = vi.fn(async () => undefined);
    vi.mocked(startThread).mockResolvedValue({
      result: { thread: { id: "thread-new" } },
    } as Awaited<ReturnType<typeof startThread>>);
    vi.mocked(resumeThread).mockResolvedValue({
      result: {
        thread: {
          id: "thread-2",
          preview: "Remote preview",
          updated_at: 9999,
          turns: [],
        },
      },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs,
      }),
    );

    await act(async () => {
      await result.current.startThread();
    });

    expect(ensureWorkspaceRuntimeCodexArgs).toHaveBeenCalledWith("ws-1", null);
    expect(vi.mocked(startThread)).toHaveBeenCalledWith("ws-1");
    const startEnsureCallOrder = ensureWorkspaceRuntimeCodexArgs.mock.invocationCallOrder[0];
    const startThreadCallOrder = vi.mocked(startThread).mock.invocationCallOrder[0];
    expect(startEnsureCallOrder).toBeLessThan(startThreadCallOrder);

    act(() => {
      result.current.setActiveThreadId("thread-2");
    });

    await waitFor(() => {
      expect(ensureWorkspaceRuntimeCodexArgs).toHaveBeenCalledWith("ws-1", "thread-2");
      expect(vi.mocked(resumeThread)).toHaveBeenCalledWith("ws-1", "thread-2");
    });

    const selectEnsureCallOrder = ensureWorkspaceRuntimeCodexArgs.mock.invocationCallOrder[1];
    const resumeThreadCallOrder = vi.mocked(resumeThread).mock.invocationCallOrder[0];
    expect(selectEnsureCallOrder).toBeLessThan(resumeThreadCallOrder);
  });

  it("applies runtime codex args before direct startThreadForWorkspace calls", async () => {
    const ensureWorkspaceRuntimeCodexArgs = vi.fn(async () => undefined);
    vi.mocked(startThread).mockResolvedValue({
      result: { thread: { id: "thread-direct-new" } },
    } as Awaited<ReturnType<typeof startThread>>);

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs,
      }),
    );

    await act(async () => {
      await result.current.startThreadForWorkspace("ws-1", { activate: false });
    });

    expect(ensureWorkspaceRuntimeCodexArgs).toHaveBeenCalledWith("ws-1", null);
    expect(vi.mocked(startThread)).toHaveBeenCalledWith("ws-1");

    const ensureCallOrder = ensureWorkspaceRuntimeCodexArgs.mock.invocationCallOrder[0];
    const startThreadCallOrder = vi.mocked(startThread).mock.invocationCallOrder[0];
    expect(ensureCallOrder).toBeLessThan(startThreadCallOrder);
  });

  it("still resumes selected thread when runtime codex args sync fails", async () => {
    const ensureWorkspaceRuntimeCodexArgs = vi.fn(async () => {
      throw new Error("runtime sync failed");
    });
    vi.mocked(resumeThread).mockResolvedValue({
      result: {
        thread: {
          id: "thread-2",
          preview: "Remote preview",
          updated_at: 9999,
          turns: [],
        },
      },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs,
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-2");
    });

    await waitFor(() => {
      expect(ensureWorkspaceRuntimeCodexArgs).toHaveBeenCalledWith("ws-1", "thread-2");
      expect(vi.mocked(resumeThread)).toHaveBeenCalledWith("ws-1", "thread-2");
    });
  });

  it("does not preflight runtime codex args on selection while a workspace thread is processing", async () => {
    const ensureWorkspaceRuntimeCodexArgs = vi.fn(async () => undefined);
    vi.mocked(resumeThread).mockImplementation(async (_workspaceId, threadId) => ({
      result: {
        thread: {
          id: threadId,
          preview: `Thread ${threadId}`,
          updated_at: 9999,
          turns: [],
        },
      },
    }));

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs,
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-1");
    });

    await waitFor(() => {
      expect(vi.mocked(resumeThread)).toHaveBeenCalledWith("ws-1", "thread-1");
    });

    vi.mocked(resumeThread).mockClear();
    ensureWorkspaceRuntimeCodexArgs.mockClear();

    act(() => {
      handlers?.onTurnStarted?.("ws-1", "thread-1", "turn-1");
    });

    await waitFor(() => {
      expect(result.current.threadStatusById["thread-1"]?.isProcessing).toBe(true);
    });

    act(() => {
      result.current.setActiveThreadId("thread-2");
    });

    await waitFor(() => {
      expect(vi.mocked(resumeThread)).toHaveBeenCalledWith("ws-1", "thread-2");
    });

    expect(ensureWorkspaceRuntimeCodexArgs).not.toHaveBeenCalled();
  });

  it("does not preflight runtime codex args on selection when a hidden thread is processing", async () => {
    const ensureWorkspaceRuntimeCodexArgs = vi.fn(async () => undefined);
    vi.mocked(resumeThread).mockImplementation(async (_workspaceId, threadId) => ({
      result: {
        thread: {
          id: threadId,
          preview: `Thread ${threadId}`,
          updated_at: 9999,
          turns: [],
        },
      },
    }));

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs,
      }),
    );

    act(() => {
      handlers?.onTurnStarted?.("ws-1", "thread-hidden", "turn-hidden-1");
      handlers?.onBackgroundThreadAction?.("ws-1", "thread-hidden", "hide");
    });

    await waitFor(() => {
      expect(result.current.threadStatusById["thread-hidden"]?.isProcessing).toBe(true);
    });

    act(() => {
      result.current.setActiveThreadId("thread-2");
    });

    await waitFor(() => {
      expect(vi.mocked(resumeThread)).toHaveBeenCalledWith("ws-1", "thread-2");
    });

    expect(ensureWorkspaceRuntimeCodexArgs).not.toHaveBeenCalled();
  });

  it("does not preflight runtime codex args on send when another workspace thread is processing", async () => {
    const ensureWorkspaceRuntimeCodexArgs = vi.fn(async () => undefined);
    vi.mocked(resumeThread).mockImplementation(async (_workspaceId, threadId) => ({
      result: {
        thread: {
          id: threadId,
          preview: `Thread ${threadId}`,
          updated_at: 9999,
          turns: [],
        },
      },
    }));
    vi.mocked(sendUserMessageService).mockResolvedValue({
      result: { turn: { id: "turn-target-1" } },
    } as Awaited<ReturnType<typeof sendUserMessageService>>);

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs,
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-busy");
    });

    await waitFor(() => {
      expect(vi.mocked(resumeThread)).toHaveBeenCalledWith("ws-1", "thread-busy");
    });

    act(() => {
      handlers?.onTurnStarted?.("ws-1", "thread-busy", "turn-busy-1");
    });

    await waitFor(() => {
      expect(result.current.threadStatusById["thread-busy"]?.isProcessing).toBe(true);
    });

    ensureWorkspaceRuntimeCodexArgs.mockClear();

    await act(async () => {
      await result.current.sendUserMessageToThread(
        workspace,
        "thread-target",
        "hello target",
      );
    });

    expect(ensureWorkspaceRuntimeCodexArgs).not.toHaveBeenCalled();
    const sendCalls = vi.mocked(sendUserMessageService).mock.calls;
    const sendCall = sendCalls[sendCalls.length - 1];
    expect(sendCall?.[0]).toBe("ws-1");
    expect(sendCall?.[1]).toBe("thread-target");
    expect(sendCall?.[2]).toBe("hello target");
  });

  it("still starts thread when runtime codex args sync fails", async () => {
    const ensureWorkspaceRuntimeCodexArgs = vi.fn(async () => {
      throw new Error("runtime sync failed");
    });
    vi.mocked(startThread).mockResolvedValue({
      result: { thread: { id: "thread-new" } },
    } as Awaited<ReturnType<typeof startThread>>);

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs,
      }),
    );

    let threadId: string | null = null;
    await act(async () => {
      threadId = await result.current.startThread();
    });

    expect(ensureWorkspaceRuntimeCodexArgs).toHaveBeenCalledWith("ws-1", null);
    expect(vi.mocked(startThread)).toHaveBeenCalledWith("ws-1");
    expect(threadId).toBe("thread-new");
  });

  it("defers trimming until scrollback settings hydrate", async () => {
    const totalItems = 240;
    const items = Array.from({ length: totalItems }, (_, index) =>
      index % 2 === 0
        ? {
            type: "userMessage",
            id: `server-user-${index}`,
            content: [{ type: "text", text: `User ${index}` }],
          }
        : {
            type: "agentMessage",
            id: `server-assistant-${index}`,
            text: `Assistant ${index}`,
          },
    );

    vi.mocked(listThreadTurns).mockResolvedValueOnce({
      result: {
        data: [
          {
            items,
          },
        ],
      },
    });
    vi.mocked(resumeThread).mockResolvedValue({
      result: {
        thread: {
          id: "thread-scrollback",
          preview: "Remote preview",
          updated_at: 9999,
          historyMode: "legacy",
          turns: [],
        },
      },
    });

    const { result, rerender } = renderHook(
      ({ scrollbackItems }) =>
        useThreads({
          activeWorkspace: workspace,
          onWorkspaceConnected: vi.fn(),
          chatHistoryScrollbackItems: scrollbackItems,
        }),
      {
        initialProps: {
          scrollbackItems: null as number | null,
        },
      },
    );

    expect(handlers).not.toBeNull();

    act(() => {
      result.current.setActiveThreadId("thread-scrollback");
    });

    await waitFor(() => {
      expect(vi.mocked(resumeThread)).toHaveBeenCalledWith(
        "ws-1",
        "thread-scrollback",
      );
    });

    await waitFor(() => {
      expect(result.current.activeItems).toHaveLength(totalItems);
    });

    rerender({ scrollbackItems: 200 });

    await waitFor(() => {
      expect(result.current.activeItems).toHaveLength(200);
    });
  });

  it("keeps the latest plan visible when a new turn starts", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-1", "turn-1", {
        explanation: " Plan note ",
        plan: [{ step: "Do it", status: "in_progress" }],
      });
    });

    expect(result.current.planByThread["thread-1"]).toEqual({
      turnId: "turn-1",
      explanation: "Plan note",
      steps: [{ step: "Do it", status: "inProgress" }],
    });

    act(() => {
      handlers?.onTurnStarted?.("ws-1", "thread-1", "turn-2");
    });

    expect(result.current.planByThread["thread-1"]).toEqual({
      turnId: "turn-1",
      explanation: "Plan note",
      steps: [{ step: "Do it", status: "inProgress" }],
    });
  });

  it("stores turn diff updates from app-server events", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onTurnDiffUpdated?.(
        "ws-1",
        "thread-1",
        "diff --git a/src/a.ts b/src/a.ts",
      );
    });

    expect(result.current.turnDiffByThread["thread-1"]).toBe(
      "diff --git a/src/a.ts b/src/a.ts",
    );
  });

  it("does not resume selected threads that already have local items", async () => {
    vi.mocked(resumeThread).mockResolvedValue({
      result: {
        thread: {
          id: "thread-3",
          preview: "Remote preview",
          updated_at: 9999,
          turns: [
            {
              items: [
                {
                  type: "userMessage",
                  id: "server-user-1",
                  content: [{ type: "text", text: "Remote hello" }],
                },
                {
                  type: "agentMessage",
                  id: "server-assistant-1",
                  text: "Remote response",
                },
              ],
            },
          ],
        },
      },
    });
    const ensureWorkspaceRuntimeCodexArgs = vi.fn(async () => undefined);

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs,
      }),
    );

    expect(handlers).not.toBeNull();

    act(() => {
      handlers?.onAgentMessageCompleted?.({
        workspaceId: "ws-1",
        threadId: "thread-3",
        itemId: "local-assistant-1",
        text: "Local response",
      });
    });

    act(() => {
      result.current.setActiveThreadId("thread-3");
    });

    await act(async () => {
      await Promise.resolve();
    });
    expect(vi.mocked(resumeThread)).not.toHaveBeenCalled();
    expect(ensureWorkspaceRuntimeCodexArgs).not.toHaveBeenCalled();

    const activeItems = result.current.activeItems;
    const hasLocal = activeItems.some(
      (item) =>
        item.kind === "message" &&
        item.role === "assistant" &&
        item.id === "local-assistant-1",
    );
    const hasRemote = activeItems.some(
      (item) => item.kind === "message" && item.id === "server-user-1",
    );
    expect(hasLocal).toBe(true);
    expect(hasRemote).toBe(false);
  });

  it("clears empty plan updates to null", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-1", "turn-1", {
        explanation: "   ",
        plan: [],
      });
    });

    expect(result.current.planByThread["thread-1"]).toBeNull();
  });

  it("normalizes plan step status values", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-1", "turn-1", {
        explanation: "",
        plan: [
          { step: "Step 1", status: "in_progress" },
          { step: "Step 2", status: "in-progress" },
          { step: "Step 3", status: "in progress" },
          { step: "Step 4", status: "completed" },
          { step: "Step 5", status: "unknown" },
        ],
      });
    });

    expect(result.current.planByThread["thread-1"]).toEqual({
      turnId: "turn-1",
      explanation: null,
      steps: [
        { step: "Step 1", status: "inProgress" },
        { step: "Step 2", status: "inProgress" },
        { step: "Step 3", status: "inProgress" },
        { step: "Step 4", status: "completed" },
        { step: "Step 5", status: "pending" },
      ],
    });
  });

  it("replaces the plan when a new turn updates it", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-1", "turn-1", {
        explanation: "First plan",
        plan: [{ step: "Step 1", status: "pending" }],
      });
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-1", "turn-2", {
        explanation: "Next plan",
        plan: [{ step: "Step 2", status: "completed" }],
      });
    });

    expect(result.current.planByThread["thread-1"]).toEqual({
      turnId: "turn-2",
      explanation: "Next plan",
      steps: [{ step: "Step 2", status: "completed" }],
    });
  });

  it("keeps plans isolated per thread", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-1", "turn-1", {
        explanation: "Thread 1 plan",
        plan: [{ step: "Step 1", status: "pending" }],
      });
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-2", "turn-2", {
        explanation: "Thread 2 plan",
        plan: [{ step: "Step 2", status: "completed" }],
      });
    });

    expect(result.current.planByThread["thread-1"]).toEqual({
      turnId: "turn-1",
      explanation: "Thread 1 plan",
      steps: [{ step: "Step 1", status: "pending" }],
    });
    expect(result.current.planByThread["thread-2"]).toEqual({
      turnId: "turn-2",
      explanation: "Thread 2 plan",
      steps: [{ step: "Step 2", status: "completed" }],
    });
  });

  it("clears completed plans when a turn finishes", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-1", "turn-1", {
        explanation: "All done",
        plan: [{ step: "Step 1", status: "completed" }],
      });
    });

    expect(result.current.planByThread["thread-1"]).toEqual({
      turnId: "turn-1",
      explanation: "All done",
      steps: [{ step: "Step 1", status: "completed" }],
    });

    act(() => {
      handlers?.onTurnCompleted?.("ws-1", "thread-1", "turn-1");
    });

    expect(result.current.planByThread["thread-1"]).toBeNull();
  });

  it("keeps plans visible on turn completion when steps remain", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-1", "turn-1", {
        explanation: "Still in progress",
        plan: [{ step: "Step 1", status: "in_progress" }],
      });
    });

    act(() => {
      handlers?.onTurnCompleted?.("ws-1", "thread-1", "turn-1");
    });

    expect(result.current.planByThread["thread-1"]).toEqual({
      turnId: "turn-1",
      explanation: "Still in progress",
      steps: [{ step: "Step 1", status: "inProgress" }],
    });
  });

  it("interrupts immediately even before a turn id is available", async () => {
    const interruptMock = vi.mocked(interruptTurn);
    interruptMock.mockResolvedValue({ result: {} });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-1");
    });

    await act(async () => {
      await result.current.interruptTurn();
    });

    expect(interruptMock).toHaveBeenCalledWith("ws-1", "thread-1", "pending");

    act(() => {
      handlers?.onTurnStarted?.("ws-1", "thread-1", "turn-1");
    });

    await waitFor(() => {
      expect(interruptMock).toHaveBeenCalledWith("ws-1", "thread-1", "turn-1");
    });
    expect(interruptMock).toHaveBeenCalledTimes(2);
  });

  it("keeps queued sends blocked while request user input is pending", async () => {
    vi.mocked(sendUserMessageService)
      .mockResolvedValueOnce({
        result: { turn: { id: "turn-1" } },
      } as Awaited<ReturnType<typeof sendUserMessageService>>)
      .mockResolvedValueOnce({
        result: { turn: { id: "turn-2" } },
      } as Awaited<ReturnType<typeof sendUserMessageService>>);
    const connectWorkspace = vi.fn().mockResolvedValue(undefined);
    const clearActiveImages = vi.fn();

    const { result } = renderHook(() => {
      const threads = useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      });
      const threadId = threads.activeThreadId;
      const status = threadId ? threads.threadStatusById[threadId] : undefined;
      const queued = useQueuedSend({
        activeThreadId: threadId,
        queueFlushPaused: threads.userInputRequests.some(r => r.params.thread_id === threadId),
        activeTurnId: threadId ? threads.activeTurnIdByThread[threadId] ?? null : null,
        isProcessing: status?.isProcessing ?? false,
        isReviewing: status?.isReviewing ?? false,
        steerEnabled: false,
        followUpMessageBehavior: "queue",
        appsEnabled: true,
        activeWorkspace: workspace,
        connectWorkspace,
        startThreadForWorkspace: threads.startThreadForWorkspace,
        sendUserMessage: threads.sendUserMessage,
        sendUserMessageToThread: threads.sendUserMessageToThread,
        startFork: threads.startFork,
        startReview: threads.startReview,
        startResume: threads.startResume,
        startCompact: threads.startCompact,
        startApps: threads.startApps,
        startMcp: threads.startMcp,
        startFast: threads.startFast,
        startStatus: threads.startStatus,
        clearActiveImages,
      });
      return { threads, queued };
    });

    expect(handlers).not.toBeNull();

    act(() => {
      result.current.threads.setActiveThreadId("thread-1");
    });

    await act(async () => {
      await result.current.threads.sendUserMessage("Start running turn");
    });

    await waitFor(() => {
      expect(result.current.threads.threadStatusById["thread-1"]?.isProcessing).toBe(true);
      expect(result.current.threads.activeTurnIdByThread["thread-1"]).toBe("turn-1");
      expect(sendUserMessageService).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      await result.current.queued.handleSend("Queued during turn");
    });

    expect(result.current.queued.activeQueue).toHaveLength(1);
    expect(sendUserMessageService).toHaveBeenCalledTimes(1);

    act(() => {
      handlers?.onRequestUserInput?.({
        workspace_id: "ws-1",
        request_id: "request-1",
        params: {
          thread_id: "thread-1",
          turn_id: "turn-1",
          item_id: "item-1",
          questions: [],
        },
      });
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.queued.activeQueue).toHaveLength(1);
    expect(sendUserMessageService).toHaveBeenCalledTimes(1);

    act(() => {
      handlers?.onTurnCompleted?.("ws-1", "thread-1", "turn-1");
    });

    expect(sendUserMessageService).toHaveBeenCalledTimes(1);
    act(() => {
      handlers?.onServerRequestResolved?.("ws-1", "thread-1", "request-1");
    });
    expect(result.current.threads.userInputRequests).toEqual([]);
    await waitFor(() => {
      expect(sendUserMessageService).toHaveBeenCalledTimes(2);
    });
    const queuedCall = vi.mocked(sendUserMessageService).mock.calls[1];
    expect(queuedCall?.[0]).toBe("ws-1");
    expect(queuedCall?.[1]).toBe("thread-1");
    expect(queuedCall?.[2]).toBe("Queued during turn");
  });

  it("keeps active turn id after request user input so interrupt targets the running turn", async () => {
    const interruptMock = vi.mocked(interruptTurn);
    interruptMock.mockResolvedValue({ result: {} });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-1");
      handlers?.onTurnStarted?.("ws-1", "thread-1", "turn-1");
      handlers?.onRequestUserInput?.({
        workspace_id: "ws-1",
        request_id: "request-1",
        params: {
          thread_id: "thread-1",
          turn_id: "turn-1",
          item_id: "item-1",
          questions: [],
        },
      });
    });

    await act(async () => {
      await result.current.interruptTurn();
    });

    expect(interruptMock).toHaveBeenCalledWith("ws-1", "thread-1", "turn-1");
    expect(interruptMock).not.toHaveBeenCalledWith("ws-1", "thread-1", "pending");
  });

  it("uses turn steer after request user input when the turn is still active", async () => {
    vi.mocked(steerTurn).mockResolvedValue({
      result: { turnId: "turn-1" },
    } as Awaited<ReturnType<typeof steerTurn>>);
    vi.mocked(sendUserMessageService).mockResolvedValue({
      result: { turn: { id: "turn-2" } },
    } as Awaited<ReturnType<typeof sendUserMessageService>>);

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        steerEnabled: true,
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-1");
      handlers?.onTurnStarted?.("ws-1", "thread-1", "turn-1");
      handlers?.onRequestUserInput?.({
        workspace_id: "ws-1",
        request_id: "request-1",
        params: {
          thread_id: "thread-1",
          turn_id: "turn-1",
          item_id: "item-1",
          questions: [],
        },
      });
    });

    expect(result.current.threadStatusById["thread-1"]?.isProcessing).toBe(true);
    expect(result.current.activeTurnIdByThread["thread-1"]).toBe("turn-1");

    await act(async () => {
      await result.current.sendUserMessage("Steer after user input");
    });

    expect(steerTurn).toHaveBeenCalledWith(
      "ws-1",
      "thread-1",
      "turn-1",
      "Steer after user input",
      [],
    );
    expect(sendUserMessageService).not.toHaveBeenCalled();
  });

  it.each(["create", "review", "reject", "mismatch", "failed turn"])(
    "keeps the parent usable when detached review fails (%s)",
    async (failure) => {
      vi.mocked(startThread).mockResolvedValueOnce(
        failure === "create"
          ? { error: { message: "failed" } }
          : { result: { thread: { id: "child" } } },
      );
      if (failure === "reject") vi.mocked(startReview).mockRejectedValueOnce(new Error("failed"));
      else if (failure === "failed turn")
        vi.mocked(startReview).mockResolvedValueOnce({
          result: {
            reviewThreadId: "child",
            turn: { status: "failed", error: { message: "failed" } },
          },
        });
      else
        vi.mocked(startReview).mockResolvedValue(
          failure === "mismatch"
            ? { result: { reviewThreadId: "parent" } }
            : { error: { message: "failed" } },
        );
      const { result } = renderHook(() =>
        useThreads({
          activeWorkspace: workspace,
          onWorkspaceConnected: vi.fn(),
          reviewDeliveryMode: "detached",
        }),
      );
      act(() => result.current.setActiveThreadId("parent"));
      await act(async () => result.current.startReview("/review check"));
      expect(result.current.activeThreadId).toBe("parent");
      expect(startReview).toHaveBeenCalledTimes(failure === "create" ? 0 : 1);
      expect(result.current.threadParentById.child).toBeUndefined();
      expect(JSON.stringify(result.current.activeItems)).not.toContain("Detached review started");
      expect(JSON.stringify(result.current.activeItems)).toContain("Review failed");
      expect(result.current.threadStatusById.parent?.isReviewing).toBeFalsy();
      expect(result.current.threadStatusById.child?.isProcessing).toBeFalsy();
      expect(archiveThread).not.toHaveBeenCalled();
    },
  );

  it("posts notices in order when the child exits before review/start returns", async () => {
    vi.mocked(startThread).mockResolvedValueOnce({ result: { thread: { id: "child" } } });
    vi.mocked(startReview).mockImplementationOnce(async () => {
      handlers?.onItemCompleted?.("ws-1", "child", { id: "exit", type: "exitedReviewMode" });
      return { result: { reviewThreadId: "child" } };
    });
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );
    act(() => result.current.setActiveThreadId("parent"));
    await act(async () => result.current.startReview("/review check"));
    expect(startThread).toHaveBeenCalledWith("ws-1");
    expect(vi.mocked(startThread).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(startReview).mock.invocationCallOrder[0],
    );
    expect(result.current.activeThreadId).toBe("parent");
    expect(JSON.stringify(result.current.activeItems)).toMatch(
      /Detached review started.*Detached review completed/,
    );
    expect(result.current.threadStatusById.child?.isReviewing).toBe(false);
  });

  it("links detached review thread to its parent", async () => {
    vi.mocked(startThread).mockResolvedValueOnce({ result: { thread: { id: "thread-review-1" } } });
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-review-1" },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await result.current.startReview("/review check this");
    });

    await waitFor(() => {
      expect(vi.mocked(startReview)).toHaveBeenCalledWith(
        "ws-1",
        "thread-review-1",
        { type: "custom", instructions: "check this" },
        "inline",
      );
    });

    expect(result.current.threadParentById["thread-review-1"]).toBe("thread-parent");
  });

  it("keeps detached collab review threads under the original parent", async () => {
    vi.mocked(startThread).mockResolvedValueOnce({ result: { thread: { id: "thread-review-1" } } });
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-review-1" },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await result.current.startReview("/review check this");
    });

    expect(result.current.threadParentById["thread-review-1"]).toBe("thread-parent");

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-parent", {
        type: "collabToolCall",
        id: "item-collab-1",
        senderThreadId: "thread-review-1",
        newThreadId: "thread-review-2",
      });
    });

    expect(result.current.threadParentById["thread-review-2"]).toBe("thread-review-1");

    const { result: threadRowsResult } = renderHook(() =>
      useThreadRows(result.current.threadParentById),
    );
    const rows = threadRowsResult.current.getThreadRows(
      [
        { id: "thread-parent", name: "Parent", updatedAt: 3 },
        { id: "thread-review-2", name: "Review Child", updatedAt: 2 },
      ],
      true,
      "ws-1",
      () => null,
    );
    expect(rows.unpinnedRows.map((row) => [row.thread.id, row.depth])).toEqual([
      ["thread-parent", 0],
      ["thread-review-2", 1],
    ]);
  });

  it("classifies live spawned threads from thread source metadata", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-child-live",
        preview: "Child live",
        source: {
          subAgent: {
            thread_spawn: {
              parent_thread_id: "thread-parent-live",
              depth: 1,
            },
          },
        },
      });
    });

    expect(result.current.threadParentById["thread-child-live"]).toBe("thread-parent-live");
    expect(result.current.isSubagentThread("ws-1", "thread-child-live")).toBe(true);
  });

  it("keeps live subagent nickname and role in sidebar summaries from thread started", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-child-live-meta",
        preview: "Review helper",
        agent_nickname: "Atlas",
        agent_role: "reviewer",
        source: {
          subAgent: {
            thread_spawn: {
              parent_thread_id: "thread-parent-live",
              depth: 1,
            },
          },
        },
      });
    });

    expect(
      result.current.threadsByWorkspace["ws-1"]?.find(
        (thread) => thread.id === "thread-child-live-meta",
      ),
    ).toMatchObject({
      id: "thread-child-live-meta",
      isSubagent: true,
      subagentNickname: "Atlas",
      subagentRole: "reviewer",
    });
  });

  it("classifies live spawned threads from top-level parent thread metadata", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-child-live-flat-parent",
        preview: "Child live flat parent",
        parent_thread_id: "thread-parent-live-flat",
      });
    });

    expect(result.current.threadParentById["thread-child-live-flat-parent"]).toBe(
      "thread-parent-live-flat",
    );
    expect(result.current.isSubagentThread("ws-1", "thread-child-live-flat-parent")).toBe(
      true,
    );
  });

  it("classifies live spawned threads from collab tool events", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-parent-live", {
        type: "collabToolCall",
        id: "item-collab-live",
        senderThreadId: "thread-parent-live",
        newThreadId: "thread-child-live-collab",
      });
    });

    expect(result.current.threadParentById["thread-child-live-collab"]).toBe(
      "thread-parent-live",
    );
    expect(result.current.isSubagentThread("ws-1", "thread-child-live-collab")).toBe(true);
  });

  it("classifies live spawned threads from spawn tool payloads with link hints", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-parent-live", {
        type: "mcpToolCall",
        id: "item-spawn-link-hints",
        tool: "spawn_agent",
        sender_thread_id: "thread-parent-live",
        new_thread_id: "thread-child-live-spawn-hint",
      });
    });

    expect(result.current.threadParentById["thread-child-live-spawn-hint"]).toBe(
      "thread-parent-live",
    );
    expect(result.current.isSubagentThread("ws-1", "thread-child-live-spawn-hint")).toBe(
      true,
    );
  });

  it("classifies collab receivers from receiver_agents metadata", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-parent-live", {
        type: "collabToolCall",
        id: "item-collab-receiver-agents",
        sender_thread_id: "thread-parent-live",
        receiver_agents: [
          {
            thread_id: "thread-child-live-agent-ref",
            agent_nickname: "Robie",
            agent_role: "explorer",
          },
        ],
      });
    });

    expect(result.current.threadParentById["thread-child-live-agent-ref"]).toBe(
      "thread-parent-live",
    );
    expect(result.current.isSubagentThread("ws-1", "thread-child-live-agent-ref")).toBe(
      true,
    );
  });

  it("enriches live collab spawn rows as soon as thread started metadata arrives", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-parent-live",
        preview: "Parent thread",
        updatedAt: 1_700_000_000_100,
      });
      result.current.setActiveThreadId("thread-parent-live");
    });

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-parent-live", {
        type: "collabAgentToolCall",
        id: "item-spawn-live",
        tool: "spawn_agent",
        status: "completed",
        sender_thread_id: "thread-parent-live",
        receiver_thread_ids: ["thread-child-live"],
        prompt: "Inspect the failing tests",
        agent_statuses: [
          {
            thread_id: "thread-child-live",
            status: "completed",
          },
        ],
      });
    });

    expect(result.current.activeItems).toContainEqual(
      expect.objectContaining({
        id: "item-spawn-live",
        kind: "tool",
        detail: "From thread-parent-live → thread-child-live",
        output: "Inspect the failing tests\n\nthread-child-live: completed",
      }),
    );

    act(() => {
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-child-live",
        preview: "Review helper",
        updatedAt: 1_700_000_000_200,
        agentNickname: "Atlas",
        agentRole: "reviewer",
        source: {
          subAgent: "thread_spawn",
        },
      });
    });

    expect(result.current.threadsByWorkspace["ws-1"]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "thread-child-live",
          isSubagent: true,
          subagentNickname: "Atlas",
          subagentRole: "reviewer",
        }),
      ]),
    );

    expect(result.current.activeItems).toContainEqual(
      expect.objectContaining({
        id: "item-spawn-live",
        kind: "tool",
        detail: "From thread-parent-live → Atlas [reviewer]",
        output: "Inspect the failing tests\n\nAtlas [reviewer]: completed",
        collabReceiver: {
          threadId: "thread-child-live",
          nickname: "Atlas",
          role: "reviewer",
        },
      }),
    );
  });

  it("hydrates live collab spawn rows from thread/read when the event only has ids", async () => {
    vi.mocked(resumeThread).mockResolvedValue({
      result: {
        thread: {
          id: "thread-parent-read",
          preview: "Parent thread",
          updatedAt: 1_700_000_000_100,
          turns: [],
        },
      },
    });
    vi.mocked(readThread).mockResolvedValue({
      result: {
        thread: {
          id: "thread-child-read",
          preview: "Review helper",
          updatedAt: 1_700_000_000_300,
          agentNickname: "Atlas",
          agentRole: "reviewer",
          source: {
            subAgent: {
              thread_spawn: {
                parent_thread_id: "thread-parent-read",
                depth: 1,
              },
            },
          },
        },
      },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-parent-read",
        preview: "Parent thread",
        updatedAt: 1_700_000_000_100,
      });
      result.current.setActiveThreadId("thread-parent-read");
    });

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-parent-read", {
        type: "collabAgentToolCall",
        id: "item-spawn-read",
        tool: "spawn_agent",
        status: "completed",
        sender_thread_id: "thread-parent-read",
        receiver_thread_ids: ["thread-child-read"],
        prompt: "Inspect the failing tests",
        agent_statuses: [
          {
            thread_id: "thread-child-read",
            status: "completed",
          },
        ],
      });
    });

    await waitFor(() => {
      expect(vi.mocked(readThread)).toHaveBeenCalledWith("ws-1", "thread-child-read");
    });

    await waitFor(() => {
      expect(result.current.threadsByWorkspace["ws-1"]).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "thread-child-read",
            isSubagent: true,
            subagentNickname: "Atlas",
            subagentRole: "reviewer",
          }),
        ]),
      );
    });

    expect(result.current.activeItems).toContainEqual(
      expect.objectContaining({
        id: "item-spawn-read",
        kind: "tool",
        detail: "From thread-parent-read → Atlas [reviewer]",
        output: "Inspect the failing tests\n\nAtlas [reviewer]: completed",
        collabReceiver: {
          threadId: "thread-child-read",
          nickname: "Atlas",
          role: "reviewer",
        },
      }),
    );
  });

  it("cascades archive to subagent descendants when parent archived", async () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onThreadStarted?.("ws-1", { id: "thread-parent", preview: "Parent" });
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-child",
        preview: "Child",
        source: {
          subAgent: {
            thread_spawn: { parent_thread_id: "thread-parent", depth: 1 },
          },
        },
      });
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-grandchild",
        preview: "Grandchild",
        source: {
          subAgent: {
            thread_spawn: { parent_thread_id: "thread-child", depth: 2 },
          },
        },
      });
    });

    expect(result.current.threadParentById["thread-child"]).toBe("thread-parent");
    expect(result.current.threadParentById["thread-grandchild"]).toBe("thread-child");
    expect(result.current.isSubagentThread("ws-1", "thread-child")).toBe(true);
    expect(result.current.isSubagentThread("ws-1", "thread-grandchild")).toBe(true);

    act(() => {
      handlers?.onThreadArchived?.("ws-1", "thread-parent");
    });

    await waitFor(() => {
      expect(vi.mocked(archiveThread)).toHaveBeenCalledWith("ws-1", "thread-child");
      expect(vi.mocked(archiveThread)).toHaveBeenCalledWith(
        "ws-1",
        "thread-grandchild",
      );
    });
    expect(vi.mocked(archiveThread)).not.toHaveBeenCalledWith("ws-1", "thread-parent");
    expect(vi.mocked(archiveThread)).toHaveBeenCalledTimes(2);

    vi.mocked(archiveThread).mockClear();

    act(() => {
      handlers?.onThreadArchived?.("ws-1", "thread-child");
    });

    expect(vi.mocked(archiveThread)).not.toHaveBeenCalled();
  });

  it("does not archive detached review children when parent archived", async () => {
    vi.mocked(startThread).mockResolvedValueOnce({ result: { thread: { id: "thread-review-1" } } });
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-review-1" },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await result.current.startReview("/review check this");
    });

    await waitFor(() => {
      expect(result.current.threadParentById["thread-review-1"]).toBe("thread-parent");
    });
    expect(result.current.isSubagentThread("ws-1", "thread-review-1")).toBe(false);

    act(() => {
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-child",
        preview: "Child",
        source: {
          subAgent: {
            thread_spawn: { parent_thread_id: "thread-parent", depth: 1 },
          },
        },
      });
    });

    vi.mocked(archiveThread).mockClear();

    act(() => {
      handlers?.onThreadArchived?.("ws-1", "thread-parent");
    });

    await waitFor(() => {
      expect(vi.mocked(archiveThread)).toHaveBeenCalledWith("ws-1", "thread-child");
    });
    expect(vi.mocked(archiveThread)).not.toHaveBeenCalledWith("ws-1", "thread-review-1");
  });

  it("archives subagent descendants spawned from detached review threads when parent archived", async () => {
    vi.mocked(startThread).mockResolvedValueOnce({ result: { thread: { id: "thread-review-1" } } });
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-review-1" },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await result.current.startReview("/review check this");
    });

    await waitFor(() => {
      expect(result.current.threadParentById["thread-review-1"]).toBe("thread-parent");
    });

    act(() => {
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-review-subagent",
        preview: "Review subagent",
        source: {
          subAgent: {
            thread_spawn: { parent_thread_id: "thread-review-1", depth: 1 },
          },
        },
      });
    });

    expect(result.current.isSubagentThread("ws-1", "thread-review-subagent")).toBe(true);
    expect(result.current.threadParentById["thread-review-subagent"]).toBe("thread-review-1");

    vi.mocked(archiveThread).mockClear();

    act(() => {
      handlers?.onThreadArchived?.("ws-1", "thread-parent");
    });

    await waitFor(() => {
      expect(vi.mocked(archiveThread)).toHaveBeenCalledWith(
        "ws-1",
        "thread-review-subagent",
      );
    });
    expect(vi.mocked(archiveThread)).not.toHaveBeenCalledWith("ws-1", "thread-review-1");
  });

  it("keeps parent unlocked and pings parent when detached child exits", async () => {
    vi.mocked(startThread).mockResolvedValueOnce({ result: { thread: { id: "thread-review-1" } } });
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-review-1" },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await result.current.startReview("/review check this");
    });

    expect(result.current.threadStatusById["thread-parent"]?.isReviewing).toBe(false);
    expect(result.current.threadStatusById["thread-parent"]?.isProcessing).toBe(false);
    expect(
      result.current.activeItems.some(
        (item) =>
          item.kind === "message" &&
          item.role === "assistant" &&
          item.text.includes("Detached review started.") &&
          item.text.includes("[Open review thread](/thread/thread-review-1)"),
      ),
    ).toBe(true);

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-review-1", {
        type: "exitedReviewMode",
        id: "review-exit-1",
      });
    });

    expect(result.current.threadStatusById["thread-parent"]?.isReviewing).toBe(false);
    expect(result.current.threadStatusById["thread-parent"]?.isProcessing).toBe(false);
    expect(
      result.current.activeItems.some(
        (item) =>
          item.kind === "message" &&
          item.role === "assistant" &&
          item.text.includes("Detached review completed.") &&
          item.text.includes("[Open review thread](/thread/thread-review-1)"),
      ),
    ).toBe(true);
  });

  it("preserves parent turn state when detached child exits", async () => {
    vi.mocked(startThread).mockResolvedValueOnce({ result: { thread: { id: "thread-review-1" } } });
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-review-1" },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await result.current.startReview("/review check this");
    });

    act(() => {
      handlers?.onTurnStarted?.("ws-1", "thread-parent", "turn-parent-1");
    });

    expect(result.current.threadStatusById["thread-parent"]?.isProcessing).toBe(true);
    expect(result.current.activeTurnIdByThread["thread-parent"]).toBe("turn-parent-1");

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-review-1", {
        type: "exitedReviewMode",
        id: "review-exit-1",
      });
    });

    expect(result.current.threadStatusById["thread-parent"]?.isProcessing).toBe(true);
    expect(result.current.activeTurnIdByThread["thread-parent"]).toBe("turn-parent-1");
    expect(
      result.current.activeItems.some(
        (item) =>
          item.kind === "message" &&
          item.role === "assistant" &&
          item.text.includes("Detached review completed.") &&
          item.text.includes("[Open review thread](/thread/thread-review-1)"),
      ),
    ).toBe(true);
  });

  it("does not stack detached completion messages when exit is emitted multiple times", async () => {
    vi.mocked(startThread).mockResolvedValueOnce({ result: { thread: { id: "thread-review-1" } } });
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-review-1" },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await result.current.startReview("/review check this");
    });

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-review-1", {
        type: "exitedReviewMode",
        id: "review-exit-1",
      });
      handlers?.onItemCompleted?.("ws-1", "thread-review-1", {
        type: "exitedReviewMode",
        id: "review-exit-1",
      });
    });

    const notices = result.current.activeItems.filter(
      (item) =>
        item.kind === "message" &&
        item.role === "assistant" &&
        item.text.includes("Detached review completed.") &&
        item.text.includes("[Open review thread](/thread/thread-review-1)"),
    );
    expect(notices).toHaveLength(1);
  });

  it("does not post detached completion notice for generic linked child reviews", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-parent", {
        type: "collabToolCall",
        id: "item-collab-link-1",
        senderThreadId: "thread-parent",
        newThreadId: "thread-linked-1",
      });
    });

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-linked-1", {
        type: "exitedReviewMode",
        id: "review-exit-linked-1",
      });
    });

    expect(
      result.current.activeItems.some(
        (item) =>
          item.kind === "message" &&
          item.role === "assistant" &&
          item.text.includes("[Open review thread](/thread/thread-linked-1)"),
      ),
    ).toBe(false);
  });

  it("restores detached review parent links after relaunch", async () => {
    vi.mocked(startThread).mockResolvedValueOnce({ result: { thread: { id: "thread-review-1" } } });
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-review-1" },
    });
    vi.mocked(listThreads).mockResolvedValue({
      result: {
        data: [
          {
            id: "thread-parent",
            preview: "Parent",
            updated_at: 10,
            cwd: workspace.path,
          },
          {
            id: "thread-review-1",
            preview: "Detached review",
            updated_at: 9,
            cwd: workspace.path,
          },
        ],
        nextCursor: null,
      },
    });

    const first = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      first.result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await first.result.current.startReview("/review check this");
    });

    expect(first.result.current.threadParentById["thread-review-1"]).toBe("thread-parent");
    expect(localStorage.getItem(STORAGE_KEY_DETACHED_REVIEW_LINKS)).toContain(
      "thread-review-1",
    );

    first.unmount();

    const second = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    await act(async () => {
      await second.result.current.listThreadsForWorkspace(workspace);
    });

    await waitFor(() => {
      expect(second.result.current.threadParentById["thread-review-1"]).toBe(
        "thread-parent",
      );
    });
  });

  it("does not create a parent link for inline reviews", async () => {
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-parent" },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "inline",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await result.current.startReview("/review check this");
    });

    await waitFor(() => {
      expect(vi.mocked(startReview)).toHaveBeenCalledWith(
        "ws-1",
        "thread-parent",
        expect.any(Object),
        "inline",
      );
    });

    expect(startThread).not.toHaveBeenCalled();
    expect(result.current.threadParentById["thread-parent"]).toBeUndefined();
    expect(localStorage.getItem(STORAGE_KEY_DETACHED_REVIEW_LINKS)).toBeNull();
  });

  it("orders thread lists, applies custom names, and keeps pin ordering stable", async () => {
    const listThreadsMock = vi.mocked(listThreads);
    listThreadsMock.mockResolvedValue({
      result: {
        data: [
          {
            id: "thread-a",
            preview: "Alpha",
            updated_at: 1000,
            cwd: workspace.path,
          },
          {
            id: "thread-b",
            preview: "Beta",
            updated_at: 3000,
            cwd: workspace.path,
          },
          {
            id: "thread-c",
            preview: "Gamma",
            updated_at: 2000,
            cwd: workspace.path,
          },
        ],
        nextCursor: null,
      },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    const { result: threadRowsResult } = renderHook(() =>
      useThreadRows(result.current.threadParentById),
    );

    await act(async () => {
      await result.current.listThreadsForWorkspace(workspace);
    });

    const initialOrder =
      result.current.threadsByWorkspace["ws-1"]?.map((thread) => thread.id) ?? [];
    expect(initialOrder).toEqual(["thread-b", "thread-c", "thread-a"]);

    act(() => {
      result.current.renameThread("ws-1", "thread-b", "Custom Beta");
    });
    expect(vi.mocked(setThreadName)).toHaveBeenCalledWith(
      "ws-1",
      "thread-b",
      "Custom Beta",
    );

    await act(async () => {
      await result.current.listThreadsForWorkspace(workspace);
    });

    const renamed = result.current.threadsByWorkspace["ws-1"]?.find(
      (thread) => thread.id === "thread-b",
    );
    expect(renamed?.name).toBe("Custom Beta");

    now = 5000;
    act(() => {
      result.current.pinThread("ws-1", "thread-c");
    });
    now = 6000;
    act(() => {
      result.current.pinThread("ws-1", "thread-a");
    });

    const { pinnedRows, unpinnedRows } = threadRowsResult.current.getThreadRows(
      result.current.threadsByWorkspace["ws-1"] ?? [],
      true,
      "ws-1",
      result.current.getPinTimestamp,
    );

    expect(pinnedRows.map((row) => row.thread.id)).toEqual([
      "thread-c",
      "thread-a",
    ]);
    expect(unpinnedRows.map((row) => row.thread.id)).toEqual(["thread-b"]);
  });

  it("keeps parent rows anchored when refresh only returns subagent children", async () => {
    vi.mocked(listThreads)
      .mockResolvedValueOnce({
        result: {
          data: [
            {
              id: "thread-parent-anchor",
              preview: "Parent",
              updated_at: 2000,
              cwd: workspace.path,
            },
            {
              id: "thread-child-anchor",
              preview: "Child",
              updated_at: 3000,
              cwd: workspace.path,
              source: {
                subAgent: {
                  thread_spawn: {
                    parent_thread_id: "thread-parent-anchor",
                    depth: 1,
                  },
                },
              },
            },
          ],
          nextCursor: null,
        },
      })
      .mockResolvedValueOnce({
        result: {
          data: [
            {
              id: "thread-child-anchor",
              preview: "Child",
              updated_at: 3500,
              cwd: workspace.path,
              source: {
                subAgent: {
                  thread_spawn: {
                    parent_thread_id: "thread-parent-anchor",
                    depth: 1,
                  },
                },
              },
            },
          ],
          nextCursor: null,
        },
      });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.listThreadsForWorkspace(workspace);
    });

    await waitFor(() => {
      expect(result.current.threadParentById["thread-child-anchor"]).toBe(
        "thread-parent-anchor",
      );
    });

    await act(async () => {
      await result.current.listThreadsForWorkspace(workspace);
    });

    expect(vi.mocked(listThreads)).toHaveBeenCalledTimes(2);
    expect(result.current.threadsByWorkspace["ws-1"]?.map((thread) => thread.id)).toEqual(
      ["thread-child-anchor", "thread-parent-anchor"],
    );

    const { result: threadRowsResult } = renderHook(() =>
      useThreadRows(result.current.threadParentById),
    );
    const rows = threadRowsResult.current.getThreadRows(
      result.current.threadsByWorkspace["ws-1"] ?? [],
      true,
      "ws-1",
      () => null,
    );
    expect(rows.unpinnedRows.map((row) => [row.thread.id, row.depth])).toEqual([
      ["thread-parent-anchor", 0],
      ["thread-child-anchor", 1],
    ]);
  });
});
