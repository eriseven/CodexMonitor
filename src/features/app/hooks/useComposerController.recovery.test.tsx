// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ComposerQueue } from "@/features/composer/components/ComposerQueue";
import { useComposerController } from "./useComposerController";

afterEach(cleanup);

it("recovers deleted drafts and queued text in their workspace without prefilling the next thread", async () => {
  const send = vi.fn();
  function useTestComposer(workspaceId: string, deleted: boolean) {
    return useComposerController({
      activeWorkspaceId: workspaceId,
      activeWorkspace: {
        id: workspaceId,
        name: "w",
        path: "/tmp",
        connected: true,
        settings: { sidebarCollapsed: false },
      },
      activeThreadId: deleted ? "next" : "t",
      activeTurnId: null,
      isProcessing: !deleted,
      isReviewing: false,
      followUpMessageBehavior: "queue",
      steerEnabled: true,
      threadResets: deleted ? { '["w","t"]': { generation: 1, deleted: true } } : {},
      sendUserMessage: send,
      sendUserMessageToThread: send,
      appsEnabled: false,
      connectWorkspace: vi.fn(),
      startThreadForWorkspace: vi.fn(),
      startFork: vi.fn(),
      startReview: vi.fn(),
      startResume: vi.fn(),
      startCompact: vi.fn(),
      startApps: vi.fn(),
      startMcp: vi.fn(),
      startFast: vi.fn(),
      startStatus: vi.fn(),
    });
  }
  const { result, rerender } = renderHook(({ id, deleted }) => useTestComposer(id, deleted), {
    initialProps: { id: "w", deleted: false },
  });
  await act(async () => {
    result.current.handleDraftChange("draft");
    await result.current.queueMessage("pending");
    result.current.attachImages(["/tmp/only-in-w.png"]);
  });
  rerender({ id: "other", deleted: false });
  expect(result.current.activeDraft).toBe("");
  expect(result.current.activeImages).toEqual([]);
  rerender({ id: "other", deleted: true });
  expect(result.current.recoveredMessages).toEqual([]);
  rerender({ id: "w", deleted: true });
  expect(result.current.activeDraft).toBe("");
  expect(result.current.activeImages).toEqual([]);
  expect(result.current.prefillDraft).toBeNull();
  const view = render(
    <ComposerQueue queuedMessages={[]} recoveredMessages={result.current.recoveredMessages} />,
  );
  expect(view.getByDisplayValue("pending")).toBeTruthy();
  expect(view.getByDisplayValue("draft")).toBeTruthy();
  for (const button of view.getAllByRole("button", { name: "Dismiss" })) fireEvent.click(button);
  expect(result.current.recoveredMessages).toEqual([]);
  expect(send).not.toHaveBeenCalled();
});
