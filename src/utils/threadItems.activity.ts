import type { ConversationItem } from "@/types";

type Tool = Extract<ConversationItem, { kind: "tool" }>;
const label = (value: unknown) => (typeof value === "string" ? value.trim().slice(0, 120) : "");
const count = (n: number, name: string) => `${n} ${name}${n === 1 ? "" : "s"}`;

function dynamicResult(value: unknown) {
  if (!Array.isArray(value) || !value.length) return "No result";
  const parts: string[] = [];
  const text = value.find(
    (part) => part?.type === "inputText" && typeof part.text === "string",
  )?.text;
  if (text) parts.push(text.slice(0, 240));
  const images = value.filter((part) => part?.type === "inputImage").length;
  const audio = value.filter((part) => part?.type === "inputAudio").length;
  if (images) parts.push(count(images, "image"));
  if (audio) parts.push(count(audio, "audio clip"));
  return parts.join(" · ") || count(value.length, "part");
}

function outputSummary(value: unknown) {
  if (typeof value === "string") return "Text output";
  if (!Array.isArray(value)) return "Output unavailable";
  const files = value.filter((part) => typeof part?.file_id === "string").length;
  const encrypted = value.filter((part) => part?.type === "encrypted_content").length;
  return [
    count(value.length, "part"),
    files && count(files, "file reference"),
    encrypted && count(encrypted, "encrypted part"),
  ]
    .filter(Boolean)
    .join(" · ");
}

// Only inline PNGs. Bound both the encoded input and the decoded pixel surface.
// Never pass server paths, URLs, or a server-selected MIME type to the browser.
const maxEncodedLength = 2 * 1024 * 1024;
function pngPreview(value: string) {
  const data = value.replace(/^data:image\/png;base64,/, "");
  if (!data.startsWith("iVBORw0KGgo") || data.length % 4 || !/^[A-Za-z0-9+/]+=*$/.test(data))
    return;
  try {
    const bytes = atob(data);
    if (
      bytes.slice(8, 16) !== "\0\0\0\rIHDR" ||
      !bytes.endsWith("\0\0\0\0IEND\xaeB\x60\x82") ||
      !bytes.includes("IDAT")
    )
      return;
    const header = new DataView(
      Uint8Array.from(bytes.slice(16, 24), (c) => c.charCodeAt(0)).buffer,
    );
    const width = header.getUint32(0),
      height = header.getUint32(4);
    if (width && height && width <= 4096 && height <= 4096)
      return "data:image/png;base64," + data;
  } catch {
    return;
  }
}

export function buildActivityItem(item: Record<string, unknown>): Tool | null {
  if (typeof item.id !== "string" || !item.id.trim() || typeof item.type !== "string")
    return null;
  const row = { kind: "tool", toolType: item.type, id: item.id, activity: true } as const;
  const status = label(item.status);
  switch (item.type) {
    case "subAgentActivity": {
      const agentThreadId = label(item.agentThreadId);
      const action = label(item.kind);
      return {
        ...row,
        title: "Sub-agent " + (action || "activity"),
        agentThreadId,
        detail: label(item.agentPath) || agentThreadId || "Unknown agent",
      };
    }
    case "dynamicToolCall": {
      const name = [label(item.namespace), label(item.tool)].filter(Boolean).join(".");
      const result = item.success === true ? "Succeeded" : item.success === false ? "Failed" : "";
      return {
        ...row,
        title: name || "Dynamic tool",
        status,
        detail: [result, dynamicResult(item.contentItems)].filter(Boolean).join(" · "),
      };
    }
    case "imageGeneration": {
      let detail = "Preview unavailable";
      let preview: string | undefined;
      if (item.failure) {
        detail =
          (item.failure as { type?: unknown }).type === "usageLimitExceeded"
            ? "Usage limit exceeded"
            : "Generation failed";
      } else if (label(item.fileId)) detail = "File reference · preview unavailable";
      else if (typeof item.result === "string") {
        if (item.result.length > maxEncodedLength) detail = "Image too large for preview";
        else if ((preview = pngPreview(item.result))) detail = "PNG";
      }
      if (label(item.savedPath)) detail += " · Saved on host";
      return { ...row, title: "Image generation", detail, status, preview };
    }
    case "hookPrompt":
      return {
        ...row,
        title: "Hook prompt",
        detail: count(Array.isArray(item.fragments) ? item.fragments.length : 0, "fragment"),
      };
    case "sleep": {
      const ms = item.durationMs;
      return {
        ...row,
        title: "Waiting",
        detail: typeof ms === "number" && Number.isSafeInteger(ms) && ms >= 0 ? ms + " ms" : "",
      };
    }
    case "functionCallOutput":
      return {
        ...row,
        title:
          [label(item.namespace), label(item.name)].filter(Boolean).join(".") ||
          "Function output",
        detail: outputSummary(item.output),
      };
    default:
      return null;
  }
}
