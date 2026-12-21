import { useCallback } from "react";
import type { Dispatch } from "react";
import type {
  ConversationItem,
  InputResponse,
  RequestUserInputRequest,
  RequestUserInputResponse,
} from "@/types";
import { respondToServerRequest, respondToUserInputRequest } from "@services/tauri";
import type { ServerRequests } from "./serverRequests";
import type { ThreadAction } from "./useThreadsReducer";

type UseThreadUserInputOptions = {
  requests: ServerRequests;
  dispatch: Dispatch<ThreadAction>;
};

function asString(value: unknown) {
  return typeof value === "string" ? value : value ? String(value) : "";
}

function buildUserInputConversationItem(
  request: RequestUserInputRequest,
  response: RequestUserInputResponse,
): Extract<ConversationItem, { kind: "userInput" }> {
  const threadId = asString(request.params.thread_id).trim();
  const turnId = asString(request.params.turn_id).trim();
  const itemId = asString(request.params.item_id).trim();
  const requestId = String(request.request_id).trim();
  const answered = response.answers ?? {};
  const secretIds = new Set(request.params.questions.filter((q) => q.isSecret).map((q) => q.id));
  const entries = request.params.questions.map((question, index) => {
    const id = question.id || `question-${index + 1}`;
    const isSecret = secretIds.has(id);
    const record = isSecret ? undefined : answered[id];
    const answers = Array.isArray(record?.answers)
      ? record.answers.map((entry) => asString(entry).trim()).filter(Boolean)
      : [];
    return {
      id,
      header: asString(question.header).trim(),
      question: asString(question.question).trim(),
      answers,
      isSecret,
    };
  });
  if (!entries.length) {
    entries.push({
      id: "user-input",
      header: "",
      question: "Input requested",
      answers: [],
      isSecret: false,
    });
  }
  return {
    id: itemId
      ? ["user-input", request.workspace_id, threadId || "thread", turnId || "turn", itemId].join(
          "-",
        )
      : [
          "user-input",
          request.workspace_id,
          threadId || "thread",
          turnId || "turn",
          `request-${requestId || "unknown"}`,
        ].join("-"),
    kind: "userInput",
    status: "answered",
    questions: entries,
  };
}

export function useThreadUserInput({ dispatch, requests }: UseThreadUserInputOptions) {
  const handleUserInputSubmit = useCallback(
    async (request: RequestUserInputRequest, response: InputResponse) => {
      if ("action" in response) {
        if (!request.params.elicitation) return;
        await requests.submit(request, () =>
          respondToServerRequest(request.workspace_id, request.request_id, response),
        );
        return;
      }
      if (request.params.elicitation) return;
      const item = buildUserInputConversationItem(request, response);
      await requests.submit(
        request,
        () => respondToUserInputRequest(request.workspace_id, request.request_id, response.answers),
        () =>
          dispatch({
            type: "upsertItem",
            workspaceId: request.workspace_id,
            threadId: request.params.thread_id,
            item,
          }),
      );
    },
    [dispatch, requests],
  );

  return { handleUserInputSubmit };
}
