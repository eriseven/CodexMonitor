import { useCallback, useRef } from "react";
import {
  canRememberCommand,
  PERMISSION_APPROVAL,
  permissionApproval,
} from "@utils/permissionApproval";
import type { ApprovalRequest, DebugEntry } from "@/types";
import { normalizeCommandTokens } from "@utils/approvalRules";
import { rememberApprovalRule, respondToServerRequest } from "@services/tauri";
import type { ServerRequests } from "./serverRequests";

type UseThreadApprovalsOptions = {
  requests: ServerRequests;
  onDebug?: (entry: DebugEntry) => void;
};

export function useThreadApprovals({ requests, onDebug }: UseThreadApprovalsOptions) {
  const approvalAllowlistRef = useRef<Record<string, string[][]>>({});

  const rememberApprovalPrefix = useCallback((workspaceId: string, command: string[]) => {
    const normalized = normalizeCommandTokens(command);
    if (!normalized.length) {
      return;
    }
    const allowlist = approvalAllowlistRef.current[workspaceId] ?? [];
    const exists = allowlist.some(
      (entry) =>
        entry.length === normalized.length &&
        entry.every((token, index) => token === normalized[index]),
    );
    if (!exists) {
      approvalAllowlistRef.current = {
        ...approvalAllowlistRef.current,
        [workspaceId]: [...allowlist, normalized],
      };
    }
  }, []);

  const handleApprovalDecision = useCallback(
    async (request: ApprovalRequest, decision: "accept" | "decline") => {
      const result =
        request.method === PERMISSION_APPROVAL
          ? permissionApproval(decision === "accept" ? request.params.permissions : {}).result
          : decision;
      await requests.submit(request, () =>
        respondToServerRequest(request.workspace_id, request.request_id, result),
      );
    },
    [requests],
  );

  const handleApprovalRemember = useCallback(
    async (request: ApprovalRequest, command: string[]) => {
      if (!canRememberCommand(request)) return;
      await requests.submit(request, async () => {
        await respondToServerRequest(request.workspace_id, request.request_id, "accept");
        rememberApprovalPrefix(request.workspace_id, command);
        try {
          await rememberApprovalRule(request.workspace_id, command);
        } catch (error) {
          onDebug?.({
            id: `${Date.now()}-client-approval-rule-error`,
            timestamp: Date.now(),
            source: "error",
            label: "approval rule error",
            payload: error instanceof Error ? error.message : String(error),
          });
        }
      });
    },
    [requests, onDebug, rememberApprovalPrefix],
  );

  return {
    approvalAllowlistRef,
    handleApprovalDecision,
    handleApprovalRemember,
  };
}
