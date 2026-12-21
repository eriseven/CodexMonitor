import { useState } from "react";
import type { McpElicitation, McpReply } from "@utils/mcpElicitation";
import { validateMcpForm } from "@utils/mcpElicitation";
import { openMcpUrl } from "@services/tauri";

type Props = {
  request: McpElicitation;
  failed?: boolean;
  count: number;
  onSubmit: (reply: McpReply) => void;
};

export function McpElicitationForm({ request, failed, count, onSubmit }: Props) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    request.mode === "form"
      ? Object.fromEntries(request.fields.map((f) => [f.name, f.initial]))
      : {},
  );
  const [error, setError] = useState("");
  const accept = () => {
    if (request.mode === "unsupported") return;
    if (request.mode === "url") {
      onSubmit({ action: "accept", content: null, _meta: null });
      return;
    }
    const result = validateMcpForm(request.fields, values);
    if (!result.content) {
      setError(result.error);
      return;
    }
    setError("");
    onSubmit({ action: "accept", content: result.content, _meta: null });
  };

  return (
    <div className="message request-user-input-message">
      <div className="bubble request-user-input-card" role="group" aria-label="MCP request">
        <div className="request-user-input-header">
          <div className="request-user-input-title">MCP · {request.serverName}</div>
          {count > 1 && <div className="request-user-input-queue">Request 1 of {count}</div>}
        </div>
        <div className="request-user-input-body">
          <div className="request-user-input-question-text">{request.message}</div>
          {request.mode === "unsupported" && <div role="alert">{request.reason}</div>}
          {request.mode === "url" && (
            <>
              <bdi className="request-user-input-question-text">{request.url}</bdi>
              <button
                type="button"
                className="secondary"
                onClick={async () => {
                  setError("");
                  try {
                    await openMcpUrl(request.url);
                  } catch {
                    setError("Could not open URL.");
                  }
                }}
              >
                Open URL
              </button>
              <div className="request-user-input-question-text">
                Confirm only after completing the requested step.
              </div>
            </>
          )}
          {request.mode === "form" &&
            request.fields.map((field) => {
              const props = {
                "aria-label": field.title,
                required: field.required,
                value: values[field.name],
                className: "request-user-input-notes",
                onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
                  setValues({ ...values, [field.name]: event.target.value }),
              };
              return (
                <label key={field.name} className="request-user-input-question">
                  <span className="request-user-input-question-text">
                    {field.title}
                    {field.required && " *"}
                  </span>
                  {field.description && (
                    <span className="request-user-input-workspace">{field.description}</span>
                  )}
                  {field.choices ? (
                    <select {...props}>
                      <option value="">Choose an option</option>
                      {field.choices.map((choice) => (
                        <option key={choice.value} value={choice.value}>
                          {choice.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      {...props}
                      autoComplete="off"
                      inputMode={field.type === "string" ? "text" : "decimal"}
                    />
                  )}
                </label>
              );
            })}
          {(error || failed) && <div role="alert">{error || "Could not send. Try again."}</div>}
        </div>
        <div className="request-user-input-actions">
          <button
            type="button"
            className="ghost"
            onClick={() => onSubmit({ action: "cancel", content: null, _meta: null })}
          >
            Cancel
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => onSubmit({ action: "decline", content: null, _meta: null })}
          >
            Decline
          </button>
          {request.mode !== "unsupported" && (
            <button type="button" className="primary" onClick={accept}>
              {request.mode === "url" ? "Confirm" : "Submit"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
