import { useCallback } from "react";
import type { Dispatch } from "react";
import type { RequestUserInputRequest } from "@/types";
import type { ServerRequests } from "./serverRequests";
import type { ThreadAction } from "./useThreadsReducer";

type UseThreadUserInputEventsOptions = {
  requests: ServerRequests;
  dispatch: Dispatch<ThreadAction>;
};

export function useThreadUserInputEvents({ dispatch, requests }: UseThreadUserInputEventsOptions) {
  return useCallback(
    (request: RequestUserInputRequest) => {
      if (!requests.register(request)) return;
      dispatch({ type: "addUserInputRequest", request });
    },
    [dispatch, requests],
  );
}
