import { useCallback, useLayoutEffect, useRef } from "react";
import { SCROLL_THRESHOLD_PX } from "../utils/messageRenderUtils";
import type { ThreadHistory } from "@threads/hooks/threadReducer/threadHistorySlice";

export type HistoryView = Pick<
  ThreadHistory,
  "generation" | "nextCursor" | "loading" | "error" | "limited" | "restart" | "manual"
>;

const TOP_THRESHOLD = 120;
const ROW_SELECTOR = "[data-history-id]";

function captureAnchor(container: HTMLDivElement) {
  const top = container.getBoundingClientRect().top;
  const rows = [];
  for (const row of container.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
    const box = row.getBoundingClientRect();
    if (box.bottom <= top) continue;
    rows.push({ id: row.dataset.historyId, offset: box.top - top });
    // Keep a fallback when prepending folds an exploration or regroups tools.
    if (rows.length === 3) break;
  }
  return { rows, height: container.scrollHeight, scrollTop: container.scrollTop };
}

function restoreAnchor(container: HTMLDivElement, anchor: ReturnType<typeof captureAnchor>) {
  const top = container.getBoundingClientRect().top;
  const rows = Array.from(container.querySelectorAll<HTMLElement>(ROW_SELECTOR));
  for (const saved of anchor.rows) {
    const row = rows.find((node) => node.dataset.historyId === saved.id);
    if (row) {
      container.scrollTop += row.getBoundingClientRect().top - top - saved.offset;
      return;
    }
  }
  container.scrollTop = anchor.scrollTop + container.scrollHeight - anchor.height;
}

export function useMessageScroll(
  scope: string,
  scrollKey: string,
  isThinking: boolean,
  history?: HistoryView,
  loadOlder?: () => void,
) {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const follow = useRef(true);
  const lastTop = useRef(0);
  const pending = useRef<{
    generation: number;
    anchor: ReturnType<typeof captureAnchor>;
  } | null>(null);

  const requestAutoScroll = useCallback(() => {
    if (!follow.current || pending.current) return;
    const container = containerRef.current;
    if (container) {
      container.scrollTop = container.scrollHeight;
      lastTop.current = container.scrollTop;
    } else {
      bottomRef.current?.scrollIntoView({ block: "end" });
    }
  }, []);

  const requestHistory = useCallback(() => {
    const container = containerRef.current;
    if (!container || !loadOlder || !history || history.loading || pending.current) return;
    if (history.nextCursor && !history.restart && history.error !== "initial") {
      pending.current = { generation: history.generation, anchor: captureAnchor(container) };
      follow.current = false;
    }
    loadOlder();
  }, [history, loadOlder]);

  const updateAutoScroll = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const top = Math.max(0, container.scrollTop);
    const upwards = top < lastTop.current;
    lastTop.current = top;
    const distance = container.scrollHeight - top - container.clientHeight;
    follow.current = distance <= SCROLL_THRESHOLD_PX && !(upwards && top <= TOP_THRESHOLD);
    if (pending.current) {
      // The user may keep reading, or explicitly scroll back down, during I/O.
      if (follow.current && distance <= 1) pending.current = null;
      else pending.current.anchor = captureAnchor(container);
      return;
    }
    if (
      upwards &&
      top <= TOP_THRESHOLD &&
      history?.nextCursor &&
      !history.error &&
      !history.manual &&
      !history.limited
    )
      requestHistory();
  }, [history, requestHistory]);

  useLayoutEffect(() => {
    pending.current = null;
    follow.current = true;
    lastTop.current = 0;
  }, [scope]);

  useLayoutEffect(() => {
    const request = pending.current;
    const container = containerRef.current;
    if (!request || !container) return;
    if (!history || history.loading === "initial" || history.error) {
      pending.current = null;
    } else if (!history.loading && request.generation !== history.generation) {
      pending.current = null;
      restoreAnchor(container, request.anchor);
      lastTop.current = container.scrollTop;
      follow.current =
        container.scrollHeight - container.scrollTop - container.clientHeight <= 1;
    }
  }, [history]);

  useLayoutEffect(requestAutoScroll, [
    scrollKey,
    isThinking,
    scope,
    requestAutoScroll,
    history?.loading,
  ]);

  return { bottomRef, containerRef, updateAutoScroll, requestAutoScroll, requestHistory };
}
