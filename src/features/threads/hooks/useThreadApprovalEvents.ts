import { useCallback } from "react";
import type { Dispatch, MutableRefObject } from "react";
import type { ApprovalRequest } from "@/types";
import { getApprovalCommandInfo, matchesCommandPrefix } from "@utils/approvalRules";
import { canRememberCommand } from "@utils/permissionApproval";
import { respondToServerRequest } from "@services/tauri";
import type { ServerRequests } from "./serverRequests";
import type { ThreadAction } from "./useThreadsReducer";

type UseThreadApprovalEventsOptions = {
  requests: ServerRequests;
  dispatch: Dispatch<ThreadAction>;
  approvalAllowlistRef: MutableRefObject<Record<string, string[][]>>;
};

export function useThreadApprovalEvents({
  dispatch,
  requests,
  approvalAllowlistRef,
}: UseThreadApprovalEventsOptions) {
  return useCallback(
    (approval: ApprovalRequest) => {
      if (!requests.register(approval)) return;
      const commandInfo = canRememberCommand(approval)
        ? getApprovalCommandInfo(approval.params ?? {})
        : null;
      const allowlist = approvalAllowlistRef.current[approval.workspace_id] ?? [];
      if (commandInfo && matchesCommandPrefix(commandInfo.tokens, allowlist)) {
        void requests.submit(approval, () =>
          respondToServerRequest(approval.workspace_id, approval.request_id, "accept"),
        );
        return;
      }
      dispatch({ type: "addApproval", approval });
    },
    [approvalAllowlistRef, dispatch, requests],
  );
}
