import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AppMention,
  ComposerSendIntent,
  FollowUpMessageBehavior,
  QueuedMessage,
  RecoveredMessage,
  ThreadResets,
  SendMessageResult,
  WorkspaceInfo,
} from "@/types";

type UseQueuedSendOptions = {
  activeThreadId: string | null;
  activeTurnId: string | null;
  isProcessing: boolean;
  isReviewing: boolean;
  queueFlushPaused?: boolean;
  threadResets?: ThreadResets;
  steerEnabled: boolean;
  followUpMessageBehavior: FollowUpMessageBehavior;
  appsEnabled: boolean;
  activeWorkspace: WorkspaceInfo | null;
  connectWorkspace: (workspace: WorkspaceInfo) => Promise<void>;
  startThreadForWorkspace: (
    workspaceId: string,
    options?: { activate?: boolean },
  ) => Promise<string | null>;
  sendUserMessage: (
    text: string,
    images?: string[],
    appMentions?: AppMention[],
    options?: { sendIntent?: ComposerSendIntent },
  ) => Promise<SendMessageResult>;
  sendUserMessageToThread: (
    workspace: WorkspaceInfo,
    threadId: string,
    text: string,
    images?: string[],
  ) => Promise<void | SendMessageResult>;
  startFork: (text: string) => Promise<void>;
  startReview: (text: string) => Promise<void>;
  startResume: (text: string) => Promise<void>;
  startCompact: (text: string) => Promise<void>;
  startApps: (text: string) => Promise<void>;
  startMcp: (text: string) => Promise<void>;
  startFast: (text: string) => Promise<void>;
  startStatus: (text: string) => Promise<void>;
  clearActiveImages: () => void;
};

type UseQueuedSendResult = {
  queuedByThread: Record<string, QueuedMessage[]>;
  activeQueue: QueuedMessage[];
  recoveredQueue: RecoveredMessage[];
  handleSend: (
    text: string,
    images?: string[],
    appMentions?: AppMention[],
    submitIntent?: ComposerSendIntent,
  ) => Promise<void>;
  queueMessage: (
    text: string,
    images?: string[],
    appMentions?: AppMention[],
  ) => Promise<void>;
  removeQueuedMessage: (threadId: string, messageId: string) => void;
};

type SlashCommandKind =
  | "apps"
  | "compact"
  | "fast"
  | "fork"
  | "mcp"
  | "new"
  | "resume"
  | "review"
  | "status";

function parseSlashCommand(text: string, appsEnabled: boolean): SlashCommandKind | null {
  if (appsEnabled && /^\/apps\b/i.test(text)) {
    return "apps";
  }
  if (/^\/fork\b/i.test(text)) {
    return "fork";
  }
  if (/^\/fast\b/i.test(text)) {
    return "fast";
  }
  if (/^\/mcp\b/i.test(text)) {
    return "mcp";
  }
  if (/^\/review\b/i.test(text)) {
    return "review";
  }
  if (/^\/compact\b/i.test(text)) {
    return "compact";
  }
  if (/^\/new\b/i.test(text)) {
    return "new";
  }
  if (/^\/resume\b/i.test(text)) {
    return "resume";
  }
  if (/^\/status\b/i.test(text)) {
    return "status";
  }
  return null;
}

export function useQueuedSend({
  activeThreadId,
  activeTurnId,
  isProcessing,
  isReviewing,
  queueFlushPaused = false,
  threadResets,
  steerEnabled,
  followUpMessageBehavior,
  appsEnabled,
  activeWorkspace,
  connectWorkspace,
  startThreadForWorkspace,
  sendUserMessage,
  sendUserMessageToThread,
  startFork,
  startReview,
  startResume,
  startCompact,
  startApps,
  startMcp,
  startFast,
  startStatus,
  clearActiveImages,
}: UseQueuedSendOptions): UseQueuedSendResult {
  const [queuedByThread, setQueuedByThread] = useState<
    Record<string, QueuedMessage[]>
  >({});
  const [inFlightByThread, setInFlightByThread] = useState<
    Record<string, QueuedMessage | null>
  >({});
  const [hasStartedByThread, setHasStartedByThread] = useState<
    Record<string, boolean>
  >({});

  // A reset switches generations synchronously, before the idle effect runs.
  // Stale callbacks (including a failed steer) still target their original queue.
  const latestResets = useRef(threadResets);
  latestResets.current = threadResets;
  const workspaceId = activeWorkspace?.id;
  const queueKey = useCallback(
    (threadId: string) => {
      const generation =
        threadResets?.[JSON.stringify([workspaceId, threadId])]?.generation ?? 0;
      return JSON.stringify([workspaceId, threadId, generation]);
    },
    [threadResets, workspaceId],
  );
  const activeKey = activeThreadId ? queueKey(activeThreadId) : null;
  // A null generation is never eligible to flush, even before the reset renders.
  const recoveryKey = JSON.stringify([workspaceId, activeThreadId, null]);

  const activeQueue = useMemo(
    () => (activeKey ? (queuedByThread[activeKey] ?? []) : []),
    [activeKey, queuedByThread],
  );

  const enqueueMessage = useCallback((threadId: string, item: QueuedMessage) => {
    setQueuedByThread((prev) => ({
      ...prev,
      [threadId]: [...(prev[threadId] ?? []), item],
    }));
  }, []);

  const removeByKey = useCallback((threadId: string, messageId: string) => {
    setQueuedByThread((prev) => ({
      ...prev,
      [threadId]: (prev[threadId] ?? []).filter((entry) => entry.id !== messageId),
    }));
  }, []);

  const prependQueuedMessage = useCallback((threadId: string, item: QueuedMessage) => {
    setQueuedByThread((prev) => ({
      ...prev,
      [threadId]: [item, ...(prev[threadId] ?? [])],
    }));
  }, []);

  const removeQueuedMessage = useCallback(
    (threadId: string, messageId: string) => {
      removeByKey(queueKey(threadId), messageId);
    },
    [queueKey, removeByKey],
  );

  const recoveredQueue = useMemo(() => {
    const recovered: RecoveredMessage[] = [];
    for (const [key, items] of Object.entries(queuedByThread)) {
      const [owner, threadId] = JSON.parse(key);
      if (owner !== workspaceId || key === queueKey(threadId)) continue;
      for (const item of items) {
        recovered.push({
          id: item.id,
          threadId,
          text: item.text || "Unsent attachment",
          dismiss: () => removeByKey(key, item.id),
        });
      }
    }
    return recovered;
  }, [queueKey, queuedByThread, removeByKey, workspaceId]);

  const createQueuedItem = useCallback(
    (text: string, images: string[], appMentions: AppMention[]): QueuedMessage => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      text,
      createdAt: Date.now(),
      images,
      ...(appMentions.length > 0 ? { appMentions } : {}),
    }),
    [],
  );

  const runSlashCommand = useCallback(
    async (command: SlashCommandKind, trimmed: string) => {
      if (command === "fork") {
        await startFork(trimmed);
        return;
      }
      if (command === "review") {
        await startReview(trimmed);
        return;
      }
      if (command === "resume") {
        await startResume(trimmed);
        return;
      }
      if (command === "compact") {
        await startCompact(trimmed);
        return;
      }
      if (command === "apps") {
        await startApps(trimmed);
        return;
      }
      if (command === "mcp") {
        await startMcp(trimmed);
        return;
      }
      if (command === "fast") {
        await startFast(trimmed);
        return;
      }
      if (command === "status") {
        await startStatus(trimmed);
        return;
      }
      if (command === "new" && activeWorkspace) {
        const threadId = await startThreadForWorkspace(activeWorkspace.id);
        const rest = trimmed.replace(/^\/new\b/i, "").trim();
        if (threadId && rest) {
          await sendUserMessageToThread(activeWorkspace, threadId, rest, []);
        }
      }
    },
    [
      activeWorkspace,
      sendUserMessageToThread,
      startFork,
      startReview,
      startResume,
      startCompact,
      startApps,
      startMcp,
      startFast,
      startStatus,
      startThreadForWorkspace,
    ],
  );

  const handleSend = useCallback(
    async (
      text: string,
      images: string[] = [],
      appMentions: AppMention[] = [],
      submitIntent: ComposerSendIntent = "default",
    ) => {
      const trimmed = text.trim();
      const command = parseSlashCommand(trimmed, appsEnabled);
      const nextImages = command ? [] : images;
      const nextMentions = command ? [] : appMentions;
      const canSteerCurrentTurn =
        isProcessing && steerEnabled && Boolean(activeTurnId);
      const effectiveIntent: ComposerSendIntent = !isProcessing
        ? "default"
        : submitIntent === "queue"
          ? "queue"
          : submitIntent === "steer"
            ? canSteerCurrentTurn
              ? "steer"
              : "queue"
            : followUpMessageBehavior === "steer" && canSteerCurrentTurn
              ? "steer"
              : "queue";
      if (!trimmed && nextImages.length === 0) {
        return;
      }
      if (activeKey && isReviewing) {
        return;
      }
      if (isProcessing && activeKey && effectiveIntent === "queue") {
        const item = createQueuedItem(trimmed, nextImages, nextMentions);
        enqueueMessage(activeKey, item);
        clearActiveImages();
        return;
      }
      if (activeWorkspace && !activeWorkspace.connected) {
        await connectWorkspace(activeWorkspace);
      }
      if (command) {
        await runSlashCommand(command, trimmed);
        clearActiveImages();
        return;
      }
      const sendResult =
        nextMentions.length > 0
          ? await sendUserMessage(trimmed, nextImages, nextMentions, {
            sendIntent: effectiveIntent,
          })
          : await sendUserMessage(trimmed, nextImages, undefined, {
              sendIntent: effectiveIntent,
            });
      if (activeKey && sendResult.invalidated) {
        enqueueMessage(recoveryKey, createQueuedItem(trimmed, nextImages, nextMentions));
      } else if (sendResult.status === "steer_failed" && activeKey && isProcessing) {
        enqueueMessage(activeKey, createQueuedItem(trimmed, nextImages, nextMentions));
      }
      clearActiveImages();
    },
    [
      activeKey,
      recoveryKey,
      appsEnabled,
      activeWorkspace,
      clearActiveImages,
      connectWorkspace,
      createQueuedItem,
      enqueueMessage,
      activeTurnId,
      followUpMessageBehavior,
      isProcessing,
      isReviewing,
      steerEnabled,
      runSlashCommand,
      sendUserMessage,
    ],
  );

  const queueMessage = useCallback(
    async (
      text: string,
      images: string[] = [],
      appMentions: AppMention[] = [],
    ) => {
      const trimmed = text.trim();
      const command = parseSlashCommand(trimmed, appsEnabled);
      const nextImages = command ? [] : images;
      const nextMentions = command ? [] : appMentions;
      if (!trimmed && nextImages.length === 0) {
        return;
      }
      if (activeKey && isReviewing) {
        return;
      }
      if (!activeKey) {
        return;
      }
      const item = createQueuedItem(trimmed, nextImages, nextMentions);
      enqueueMessage(activeKey, item);
      clearActiveImages();
    },
    [activeKey, appsEnabled, clearActiveImages, createQueuedItem, enqueueMessage, isReviewing],
  );

  useEffect(() => {
    if (!activeKey) {
      return;
    }
    const inFlight = inFlightByThread[activeKey];
    if (!inFlight) {
      return;
    }
    if (isProcessing || isReviewing) {
      if (!hasStartedByThread[activeKey]) {
        setHasStartedByThread((prev) => ({
          ...prev,
          [activeKey]: true,
        }));
      }
      return;
    }
    if (hasStartedByThread[activeKey]) {
      setInFlightByThread((prev) => ({ ...prev, [activeKey]: null }));
      setHasStartedByThread((prev) => ({ ...prev, [activeKey]: false }));
    }
  }, [activeKey, hasStartedByThread, inFlightByThread, isProcessing, isReviewing]);

  useEffect(() => {
    if (!activeKey || isProcessing || isReviewing || queueFlushPaused) {
      return;
    }
    if (inFlightByThread[activeKey]) {
      return;
    }
    const queue = queuedByThread[activeKey] ?? [];
    if (queue.length === 0) {
      return;
    }
    const nextItem = queue[0];
    setInFlightByThread((prev) => ({ ...prev, [activeKey]: nextItem }));
    setHasStartedByThread((prev) => ({ ...prev, [activeKey]: false }));
    setQueuedByThread((prev) => ({
      ...prev,
      [activeKey]: (prev[activeKey] ?? []).slice(1),
    }));
    (async () => {
      try {
        const trimmed = nextItem.text.trim();
        const command = parseSlashCommand(trimmed, appsEnabled);
        if (command) {
          await runSlashCommand(command, trimmed);
        } else {
          const queuedMentions = nextItem.appMentions ?? [];
          const result =
            queuedMentions.length > 0
              ? await sendUserMessage(nextItem.text, nextItem.images ?? [], queuedMentions)
              : await sendUserMessage(nextItem.text, nextItem.images ?? []);
          if (result?.status === "blocked") {
            const [owner, id, generation] = JSON.parse(activeKey);
            const reset = latestResets.current?.[JSON.stringify([owner, id])];
            if (result.invalidated || (reset && reset.generation !== generation)) {
              prependQueuedMessage(recoveryKey, nextItem);
            }
          }
        }
      } catch {
        setInFlightByThread((prev) => ({ ...prev, [activeKey]: null }));
        setHasStartedByThread((prev) => ({ ...prev, [activeKey]: false }));
        prependQueuedMessage(activeKey, nextItem);
      }
    })();
  }, [
    activeKey,
    recoveryKey,
    appsEnabled,
    inFlightByThread,
    isProcessing,
    isReviewing,
    queueFlushPaused,
    prependQueuedMessage,
    queuedByThread,
    runSlashCommand,
    sendUserMessage,
  ]);

  return {
    queuedByThread,
    activeQueue,
    recoveredQueue,
    handleSend,
    queueMessage,
    removeQueuedMessage,
  };
}
