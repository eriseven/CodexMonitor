import type { AppServerEvent } from "../types";

export const SUPPORTED_APP_SERVER_METHODS = [
  "app/list/updated",
  "account/login/completed",
  "account/rateLimits/updated",
  "account/updated",
  "codex/backgroundThread",
  "codex/connected",
  "codex/disconnected",
  "serverRequest/resolved",
  "codex/event/skills_update_available",
  "skills/changed",
  "error",
  "warning",
  "configWarning",
  "deprecationNotice",
  "model/rerouted",
  "thread/settings/updated",
  "hook/completed",
  "hook/started",
  "item/agentMessage/delta",
  "item/commandExecution/outputDelta",
  "item/commandExecution/terminalInteraction",
  "item/completed",
  "item/fileChange/outputDelta",
  "item/fileChange/patchUpdated",
  "item/mcpToolCall/progress",
  "item/plan/delta",
  "item/reasoning/summaryPartAdded",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/textDelta",
  "item/started",
  "item/tool/requestUserInput",
  "mcpServer/elicitation/request",
  "thread/archived",
  "thread/closed",
  "thread/deleted",
  "thread/reverted",
  "thread/name/updated",
  "thread/status/changed",
  "thread/started",
  "thread/tokenUsage/updated",
  "thread/unarchived",
  "turn/completed",
  "turn/diff/updated",
  "turn/plan/updated",
  "turn/started",
] as const;

export type SupportedAppServerMethod = (typeof SUPPORTED_APP_SERVER_METHODS)[number];

export const METHODS_HANDLED_OUTSIDE_USE_APP_SERVER_EVENTS = [
  "app/list/updated",
  "codex/event/skills_update_available",
  "skills/changed",
] as const satisfies readonly SupportedAppServerMethod[];

const SUPPORTED_METHOD_SET = new Set<string>(SUPPORTED_APP_SERVER_METHODS);

function getAppServerMessageObject(
  event: AppServerEvent,
): Record<string, unknown> | null {
  if (!event || typeof event !== "object") {
    return null;
  }
  const message = (event as { message?: unknown }).message;
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return null;
  }
  return message as Record<string, unknown>;
}

export function getAppServerRawMethod(event: AppServerEvent): string | null {
  const message = getAppServerMessageObject(event);
  if (!message) {
    return null;
  }
  const method = message.method;
  if (typeof method !== "string") {
    return null;
  }
  const trimmed = method.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isSupportedAppServerMethod(
  method: string,
): method is SupportedAppServerMethod {
  return SUPPORTED_METHOD_SET.has(method);
}

export function getAppServerParams(event: AppServerEvent): Record<string, unknown> {
  const message = getAppServerMessageObject(event);
  if (!message) {
    return {};
  }
  const params = message.params;
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return {};
  }
  return params as Record<string, unknown>;
}

export function getAppServerRequestId(event: AppServerEvent): string | number | null {
  const message = getAppServerMessageObject(event);
  if (!message) {
    return null;
  }
  const requestId = message.id;
  if (typeof requestId === "number" || typeof requestId === "string") {
    return requestId;
  }
  return null;
}

export function isApprovalRequestMethod(method: string): boolean {
  return method.endsWith("requestApproval");
}

export function isSkillsUpdateAvailableEvent(event: AppServerEvent): boolean {
  const method = getAppServerRawMethod(event);
  return method === "skills/changed" || method === "codex/event/skills_update_available";
}

export function isAppListUpdatedEvent(event: AppServerEvent): boolean {
  return getAppServerRawMethod(event) === "app/list/updated";
}

export type ToolUpdate = {
  threadId: string;
  turnId: string;
  itemId: string;
} & (
  { toolType: "mcpToolCall"; message: string } | { toolType: "fileChange"; changes: unknown[] }
);

function nonempty(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

export function parseToolUpdate(
  method: string,
  params: Record<string, unknown>,
): ToolUpdate | null {
  const { threadId, turnId, itemId, message, changes } = params;
  if (!nonempty(threadId) || !nonempty(turnId) || !nonempty(itemId)) return null;
  const target = { threadId, turnId, itemId };
  if (method === "item/mcpToolCall/progress" && nonempty(message)) {
    return { ...target, toolType: "mcpToolCall", message: message.trim().slice(0, 500) };
  }
  if (
    method === "item/fileChange/patchUpdated" &&
    Array.isArray(changes) &&
    changes.every(
      (change) =>
        nonempty(change?.path) &&
        typeof change.diff === "string" &&
        ["add", "delete", "update"].includes(change.kind?.type),
    )
  ) {
    return { ...target, toolType: "fileChange", changes };
  }
  return null;
}

export type RuntimeNotification =
  | { threadId: string; settings: { model: string; effort?: string | null } }
  | { threadId: string | null; title: string; message: string };

export function parseRuntimeNotification(
  method: string,
  params: Record<string, unknown>,
): RuntimeNotification | null {
  const { threadId, turnId, fromModel, toModel, reason } = params;
  if (method === "thread/settings/updated") {
    const settings = params.threadSettings as Record<string, unknown> | null;
    if (!nonempty(threadId) || !nonempty(settings?.model)) return null;
    const { model, effort } = settings;
    if (effort != null && !nonempty(effort)) return null;
    return {
      threadId,
      settings: {
        model: model.trim().slice(0, 120),
        effort: typeof effort === "string" ? effort.trim().slice(0, 60) : effort,
      },
    };
  }
  if (method === "model/rerouted") {
    if (!nonempty(threadId) || !nonempty(turnId) || !nonempty(fromModel) || !nonempty(toModel))
      return null;
    const why =
      reason === "highRiskCyberActivity"
        ? "High-risk cyber activity"
        : "Server routing decision";
    return {
      threadId,
      title: "Model rerouted",
      message: `Turn ${turnId}: ${fromModel.slice(0, 120)} → ${toModel.slice(0, 120)} (${why})`,
    };
  }
  const warning = method === "warning";
  if (warning && threadId != null && !nonempty(threadId)) return null;
  if (!warning && method !== "configWarning" && method !== "deprecationNotice") return null;
  const summary = warning ? params.message : params.summary;
  if (!nonempty(summary)) return null;
  return {
    threadId: warning && nonempty(threadId) ? threadId : null,
    title: warning
      ? "Warning"
      : method === "configWarning"
        ? "Configuration warning"
        : "Deprecation notice",
    message: summary.trim().split(/\r?\n/, 1)[0].slice(0, 500),
  };
}

export function notificationThread(params: Record<string, unknown>) {
  return nonempty(params.threadId) ? params.threadId : null;
}
