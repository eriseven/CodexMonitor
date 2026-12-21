import { useMemo, useState } from "react";
import { McpElicitationForm } from "./McpElicitationForm";
import type {
  InputResponse,
  RequestUserInputRequest,
  RequestUserInputResponse,
} from "../../../types";

type RequestUserInputMessageProps = {
  requests: RequestUserInputRequest[];
  activeThreadId: string | null;
  activeWorkspaceId?: string | null;
  onSubmit: (request: RequestUserInputRequest, response: InputResponse) => void;
};

type SelectionState = Record<string, number | null>;
type NotesState = Record<string, string>;

export function RequestUserInputMessage({
  requests,
  activeThreadId,
  activeWorkspaceId,
  onSubmit,
}: RequestUserInputMessageProps) {
  const activeRequests = useMemo(
    () =>
      requests.filter((request) => {
        if (!activeThreadId) {
          return false;
        }
        if (request.params.thread_id !== activeThreadId) {
          return false;
        }
        if (activeWorkspaceId && request.workspace_id !== activeWorkspaceId) {
          return false;
        }
        return true;
      }),
    [requests, activeThreadId, activeWorkspaceId],
  );
  const activeRequest = activeRequests[0];
  if (!activeRequest) return null;
  const key = JSON.stringify([
    activeRequest.workspace_id,
    activeThreadId,
    activeRequest.request_id,
  ]);
  if (activeRequest.params.elicitation) {
    return (
      <McpElicitationForm
        key={key}
        request={activeRequest.params.elicitation}
        count={activeRequests.length}
        failed={activeRequest.failed}
        onSubmit={(reply) => onSubmit(activeRequest, reply)}
      />
    );
  }
  return (
    <InputForm
      key={key}
      activeRequest={activeRequest}
      totalRequests={activeRequests.length}
      onSubmit={onSubmit}
    />
  );
}

function InputForm({
  activeRequest,
  totalRequests,
  onSubmit,
}: {
  activeRequest: RequestUserInputRequest;
  totalRequests: number;
  onSubmit: RequestUserInputMessageProps["onSubmit"];
}) {
  const [selections, setSelections] = useState<SelectionState>({});
  const [notes, setNotes] = useState<NotesState>(() =>
    Object.fromEntries(activeRequest.params.questions.map((question) => [question.id, ""])),
  );
  const { questions } = activeRequest.params;

  const buildAnswers = () => {
    const answers: RequestUserInputResponse["answers"] = Object.create(null);
    questions.forEach((question, index) => {
      if (!question.id) {
        return;
      }
      const answerList: string[] = [];
      const key = question.id || `question-${index}`;
      const selectedIndex = selections[key];
      const options = question.options ?? [];
      const hasOptions = options.length > 0;
      if (hasOptions && selectedIndex !== null) {
        const selected = options[selectedIndex];
        const selectedValue = selected?.label?.trim() || selected?.description?.trim() || "";
        if (selectedValue) {
          answerList.push(selectedValue);
        }
      }
      const raw = notes[key] ?? "";
      const note = question.isSecret ? raw : raw.trim();
      if (note) {
        if (hasOptions) {
          answerList.push(`user_note: ${note}`);
        } else {
          answerList.push(note);
        }
      }
      answers[question.id] = { answers: answerList };
    });
    return answers;
  };

  const handleSelect = (questionId: string, optionIndex: number) => {
    setSelections((current) => ({ ...current, [questionId]: optionIndex }));
  };

  const handleNotesChange = (questionId: string, value: string) => {
    setNotes((current) => ({ ...current, [questionId]: value }));
  };

  const handleSubmit = () => {
    const answers = buildAnswers();
    const secretIds = new Set(questions.filter((q) => q.isSecret).map((q) => q.id));
    setNotes(
      Object.fromEntries(
        Object.entries(notes).map(([id, note]) => [id, secretIds.has(id) ? "" : note]),
      ),
    );
    setSelections(
      Object.fromEntries(Object.entries(selections).filter(([id]) => !secretIds.has(id))),
    );
    onSubmit(activeRequest, { answers });
  };

  return (
    <div className="message request-user-input-message">
      <div
        className="bubble request-user-input-card"
        role="group"
        aria-label="User input requested"
      >
        <div className="request-user-input-header">
          <div className="request-user-input-title">Input requested</div>
          {totalRequests > 1 ? (
            <div className="request-user-input-queue">{`Request 1 of ${totalRequests}`}</div>
          ) : null}
        </div>
        <div className="request-user-input-body">
          {questions.length ? (
            questions.map((question, index) => {
              const questionId = question.id || `question-${index}`;
              const selectedIndex = selections[questionId];
              const options = question.options ?? [];
              const notePlaceholder = question.isOther
                ? "Type your answer (optional)"
                : options.length
                  ? "Add notes (optional)"
                  : "Type your answer (optional)";
              return (
                <section key={questionId} className="request-user-input-question">
                  {question.header ? (
                    <div className="request-user-input-question-header">{question.header}</div>
                  ) : null}
                  <div className="request-user-input-question-text">{question.question}</div>
                  {options.length ? (
                    <div className="request-user-input-options">
                      {options.map((option, optionIndex) => (
                        <button
                          key={`${questionId}-${optionIndex}`}
                          type="button"
                          className={`request-user-input-option${
                            selectedIndex === optionIndex ? " is-selected" : ""
                          }`}
                          onClick={() => handleSelect(questionId, optionIndex)}
                        >
                          <div className="request-user-input-option-label">{option.label}</div>
                          {option.description ? (
                            <div className="request-user-input-option-description">
                              {option.description}
                            </div>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {question.isSecret ? (
                    <input
                      type="password"
                      autoComplete="new-password"
                      spellCheck={false}
                      autoCapitalize="off"
                      aria-label={question.question || question.header || "Secret answer"}
                      className="request-user-input-notes"
                      value={notes[questionId] ?? ""}
                      onChange={(event) => handleNotesChange(questionId, event.target.value)}
                    />
                  ) : (
                    <textarea
                      className="request-user-input-notes"
                      placeholder={notePlaceholder}
                      value={notes[questionId] ?? ""}
                      onChange={(event) => handleNotesChange(questionId, event.target.value)}
                      rows={2}
                    />
                  )}
                </section>
              );
            })
          ) : (
            <div className="request-user-input-empty">No questions provided.</div>
          )}
        </div>
        {activeRequest.failed && (
          <div role="alert">Could not send. Check your answers and try again.</div>
        )}
        <div className="request-user-input-actions">
          <button className="primary" onClick={handleSubmit}>
            Submit
          </button>
        </div>
      </div>
    </div>
  );
}
