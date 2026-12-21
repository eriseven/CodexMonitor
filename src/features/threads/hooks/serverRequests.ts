import type { Dispatch } from "react";
import type { ApprovalRequest, RequestUserInputRequest } from "@/types";
import type { ThreadAction } from "./useThreadsReducer";

type Request = ApprovalRequest | RequestUserInputRequest;
type Pending = { request: Request; sending: boolean };
type Id = string | number;
const RECENT_REQUEST_LIMIT = 512;

function threadOf(request: Request) {
  const params = request.params;
  return String(("threadId" in params && params.threadId) || params.thread_id || "");
}

// The registry is synchronous so two events/clicks in one React batch cannot
// submit twice. Keep only keys, never answers, after a request is resolved.
export function createServerRequests(dispatch: Dispatch<ThreadAction>) {
  const pending = new Map<string, Pending>();
  const resolved = new Map<string, string>();
  const key = (workspace: string, id: Id) => JSON.stringify([workspace, id]);

  function register(request: Request) {
    const id = key(request.workspace_id, request.request_id);
    if (pending.has(id) || resolved.has(id)) return false;
    pending.set(id, { request, sending: false });
    return true;
  }

  function resolve(workspace: string, thread: string, requestId: Id) {
    const id = key(workspace, requestId);
    const entry = pending.get(id);
    if (!entry || threadOf(entry.request) !== thread) return;
    pending.delete(id);
    resolved.set(id, workspace);
    if (resolved.size > RECENT_REQUEST_LIMIT) resolved.delete(resolved.keys().next().value!);
    dispatch({
      type: "method" in entry.request ? "removeApproval" : "removeUserInputRequest",
      requestId,
      workspaceId: workspace,
    });
  }

  function clear(workspace?: string, thread?: string, turn?: string) {
    for (const { request } of pending.values()) {
      if (workspace && request.workspace_id !== workspace) continue;
      if (thread && threadOf(request) !== thread) continue;
      const params = request.params;
      const turnId = "turnId" in params ? params.turnId : params.turn_id;
      if (turn && turn !== turnId) continue;
      resolve(request.workspace_id, threadOf(request), request.request_id);
    }
    if (!thread) {
      for (const [id, owner] of resolved) {
        if (!workspace || owner === workspace) resolved.delete(id);
      }
    }
  }

  async function submit(request: Request, send: () => Promise<unknown>, onSent?: () => void) {
    const id = key(request.workspace_id, request.request_id);
    const entry = pending.get(id);
    if (!entry || entry.request !== request || entry.sending) return;
    entry.sending = true;
    try {
      await send();
    } catch {
      if (pending.get(id) !== entry) return;
      entry.sending = false;
      const retry = { ...request, failed: true };
      entry.request = retry;
      dispatch({ type: "serverRequestFailed", request: retry });
      return;
    }
    if (pending.get(id) !== entry) return;
    onSent?.();
    resolve(request.workspace_id, threadOf(request), request.request_id);
  }

  return { register, resolve, clear, submit };
}

export type ServerRequests = ReturnType<typeof createServerRequests>;
