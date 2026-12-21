// @vitest-environment jsdom
import { useMemo, useReducer } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { AppServerEvent } from "@/types";
import { useAppServerEvents } from "@app/hooks/useAppServerEvents";
import { createServerRequests } from "@threads/hooks/serverRequests";
import { useThreadUserInputEvents } from "@threads/hooks/useThreadUserInputEvents";
import { useThreadUserInput } from "@threads/hooks/useThreadUserInput";
import { initialState, threadReducer } from "@threads/hooks/useThreadsReducer";
import { RequestUserInputMessage } from "./RequestUserInputMessage";

let emit: (event: AppServerEvent) => void;
vi.mock("@services/events", () => ({
  subscribeAppServerEvents: (callback: typeof emit) => {
    emit = callback;
    return () => {};
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

function Harness({ thread = "t" }: { thread?: string }) {
  const [state, dispatch] = useReducer(threadReducer, initialState);
  const requests = useMemo(() => createServerRequests(dispatch), []);
  const onRequestUserInput = useThreadUserInputEvents({ dispatch, requests });
  const { handleUserInputSubmit } = useThreadUserInput({ dispatch, requests });
  useAppServerEvents({
    onRequestUserInput,
    onServerRequestResolved: requests.resolve,
    onRequestsInvalidated: requests.clear,
  });
  return (
    <>
      <output>{JSON.stringify(state.itemsByThread)}</output>
      <RequestUserInputMessage
        requests={state.userInputRequests}
        activeThreadId={thread}
        activeWorkspaceId="w"
        onSubmit={handleUserInputSubmit}
      />
    </>
  );
}

function ask(params: Record<string, unknown>, id: number | string = 0) {
  act(() =>
    emit({
      workspace_id: "w",
      message: {
        method: "mcpServer/elicitation/request",
        id,
        params: {
          serverName: "local-test",
          threadId: "t",
          turnId: null,
          message: "Choose",
          ...params,
        },
      },
    }),
  );
}
function resolved(id: number | string) {
  act(() =>
    emit({
      workspace_id: "w",
      message: {
        method: "serverRequest/resolved",
        params: { threadId: "t", requestId: id },
      },
    }),
  );
}
function expectReply(requestId: string | number, action: string, content: unknown = null) {
  expect(invoke).toHaveBeenCalledWith("respond_to_server_request", {
    workspaceId: "w",
    requestId,
    result: { action, content, _meta: null },
  });
}
const form = {
  mode: "form",
  requestedSchema: {
    type: "object",
    properties: {
      name: { type: "string", minLength: 2, maxLength: 5 },
      count: { type: "integer", minimum: 0, maximum: 2 },
      score: { type: "number" },
      enabled: { type: "boolean" },
      color: { type: "string", enum: ["red", "blue"] },
      region: { type: "string", oneOf: [{ const: "us", title: "America" }] },
      optional: { type: "string" },
    },
    required: ["name", "count", "enabled", "color"],
  },
};
const change = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("validates required and bounded fields, submits typed content once and retires the request", async () => {
  render(<Harness />);
  ask(form);
  ask(form);
  expect(screen.getByText(/local-test/)).toBeTruthy();
  click("Submit");
  expect(screen.getByRole("alert")).toBeTruthy();
  change("enabled", "false");
  change("color", "blue");
  change("region", "us");
  change("score", "0.25");
  change("count", "1");
  change("name", "x");
  click("Submit");
  change("name", "Alice");
  for (const input of ["1.5", "-1", "3", "NaN"]) {
    change("count", input);
    click("Submit");
  }
  expect(invoke).not.toHaveBeenCalled();
  change("count", "0");
  let finish!: () => void;
  vi.mocked(invoke).mockReturnValueOnce(
    new Promise<void>((r) => {
      finish = r;
    }),
  );
  click("Submit");
  click("Submit");
  expect(invoke).toHaveBeenCalledTimes(1);
  expectReply(0, "accept", {
    enabled: false,
    color: "blue",
    region: "us",
    score: 0.25,
    name: "Alice",
    count: 0,
  });
  resolved(0);
  await act(async () => finish());
  expect(screen.queryByText("Submit")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("{}");
});

it("clears only matching turn requests and keeps standalone requests until closure", () => {
  render(<Harness />);
  ask({ ...form, turnId: "turn", message: "Attached" });
  ask({ ...form, message: "Standalone" }, 1);
  const complete = (id: string) =>
    act(() =>
      emit({
        workspace_id: "w",
        message: { method: "turn/completed", params: { threadId: "t", turn: { id } } },
      }),
    );
  complete("other");
  expect(screen.getByText("Attached")).toBeTruthy();
  complete("turn");
  expect(screen.getByText("Standalone")).toBeTruthy();
  act(() =>
    emit({ workspace_id: "w", message: { method: "thread/closed", params: { threadId: "t" } } }),
  );
  expect(screen.queryByText("Submit")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

it("requires separate explicit URL opening and confirmation and handles nullable turn IDs", async () => {
  render(<Harness />);
  const url = "https://example.invalid/confirm";
  ask({ mode: "url", url, elicitationId: "e" }, "req");
  expect(screen.getByText(url)).toBeTruthy();
  expect(openUrl).not.toHaveBeenCalled();
  await act(async () => {
    click("Open URL");
  });
  expect(openUrl).toHaveBeenCalledWith(url);
  expect(invoke).not.toHaveBeenCalled();
  await act(async () => {
    click("Confirm");
  });
  expectReply("req", "accept");
  expect(screen.queryByText(url)).toBeNull();
});

it.each([
  { mode: "url", url: "javascript:alert(1)" },
  { mode: "url", url: "file:///tmp/local" },
  { mode: "openai/userVerification" },
  { mode: "openai/form" },
  { mode: "future" },
  { mode: "form", requestedSchema: { type: "object", properties: { tags: { type: "array" } } } },
  {
    mode: "form",
    requestedSchema: { type: "object", properties: { x: { type: "string", pattern: "." } } },
  },
])("offers decline and cancel only for unsupported %j", async (params) => {
  render(<Harness />);
  ask(params, "0");
  expect(screen.getByRole("alert").textContent).toBeTruthy();
  expect(screen.queryByText("Submit")).toBeNull();
  expect(screen.queryByText("Confirm")).toBeNull();
  expect(screen.queryByText("Open URL")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  await act(async () => {
    click("Decline");
  });
  expectReply("0", "decline");
  ask(params, 0);
  await act(async () => {
    click("Cancel");
  });
  expectReply(0, "cancel");
  expect(openUrl).not.toHaveBeenCalled();
});

it("isolates drafts on thread switches, retries failures and advances the queue on external resolution", async () => {
  const { rerender } = render(<Harness />);
  ask(form);
  ask({ ...form, threadId: "b" }, 1);
  ask({ ...form, message: "Next" }, 2);
  change("name", "Alice");
  rerender(<Harness thread="b" />);
  expect((screen.getByLabelText("name") as HTMLInputElement).value).toBe("");
  rerender(<Harness />);
  expect((screen.getByLabelText("name") as HTMLInputElement).value).toBe("");
  resolved(0);
  expect(screen.getByText("Next")).toBeTruthy();
  vi.mocked(invoke).mockRejectedValueOnce(new Error("private"));
  await act(async () => {
    click("Cancel");
  });
  expect(screen.getByRole("alert").textContent).not.toContain("private");
  await act(async () => {
    click("Cancel");
  });
  expectReply(2, "cancel");
  expect(screen.queryByText("Submit")).toBeNull();
  rerender(<Harness thread="b" />);
  expect(screen.getByText("Submit")).toBeTruthy();
  act(() => emit({ workspace_id: "w", message: { method: "codex/disconnected" } }));
  expect(screen.queryByText("Submit")).toBeNull();
});
