export const PERMISSION_APPROVAL = "item/permissions/requestApproval";

export function canRememberCommand(request: { method: string; params: Record<string, unknown> }) {
  const { method, params } = request;
  return (
    method === "item/commandExecution/requestApproval" &&
    (params.kind == null || params.kind === "command") &&
    !(params.additionalPermissions ?? params.additional_permissions) &&
    !(params.networkApprovalContext ?? params.network_approval_context)
  );
}

type FileAccess = "read" | "write" | "deny";
type FileEntry = { access: FileAccess; path: Record<string, unknown> };
type FilePermissions = {
  read: string[] | null;
  write: string[] | null;
  entries?: FileEntry[];
  globScanMaxDepth?: number;
};
export type PermissionResult = {
  scope: "turn";
  permissions: { network?: { enabled: true }; fileSystem?: FilePermissions };
};

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function onlyKeys(value: Record<string, unknown>, allowed: string[]) {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function validPath(path: unknown): path is string {
  return typeof path === "string" && !!path.trim() && !/\p{Cc}/u.test(path);
}

function describePath(path: Record<string, unknown>) {
  if (path.type === "path" && onlyKeys(path, ["type", "path"]) && validPath(path.path))
    return path.path;
  if (
    path.type === "glob_pattern" &&
    onlyKeys(path, ["type", "pattern"]) &&
    validPath(path.pattern)
  )
    return "Glob " + path.pattern;
  if (path.type === "special" && onlyKeys(path, ["type", "value"]) && record(path.value)) {
    const { kind, subpath } = path.value;
    if (
      kind === "project_roots" &&
      onlyKeys(path.value, ["kind", "subpath"]) &&
      (subpath == null || validPath(subpath))
    ) {
      return "Project roots" + (subpath ? "/" + subpath : "");
    }
    if (!onlyKeys(path.value, ["kind"])) return null;
    if (kind === "root" || kind === "minimal" || kind === "tmpdir" || kind === "slash_tmp") {
      return "Special path " + kind;
    }
  }
  return null;
}

// Entries are authoritative. Never drop a deny constraint or merge legacy
// projections back into an entry-based grant.
function readFiles(raw: unknown, lines: string[]): FilePermissions | null {
  if (!record(raw) || !onlyKeys(raw, ["read", "write", "entries", "globScanMaxDepth"])) return null;
  const files: FilePermissions = { read: null, write: null };
  const labels = { read: "Read", write: "Write", deny: "Deny" };
  if (raw.globScanMaxDepth != null) {
    const depth = raw.globScanMaxDepth;
    if (typeof depth !== "number" || !Number.isSafeInteger(depth) || depth < 0) return null;
    files.globScanMaxDepth = depth;
  }
  if (raw.entries != null) {
    if (!Array.isArray(raw.entries)) return null;
    files.entries = [];
    for (const entry of raw.entries) {
      if (!record(entry) || !onlyKeys(entry, ["access", "path"]) || !record(entry.path))
        return null;
      const { access, path } = entry;
      const label = describePath(path);
      if (!label || (access !== "read" && access !== "write" && access !== "deny")) return null;
      files.entries.push({ access, path });
      lines.push(labels[access] + " " + label);
    }
  } else {
    for (const access of ["read", "write"] as const) {
      const paths = raw[access];
      if (paths == null) continue;
      if (!Array.isArray(paths) || !paths.every(validPath)) return null;
      files[access] = paths;
      paths.forEach((path) => lines.push(labels[access] + " " + path));
    }
  }
  return files;
}

export function permissionApproval(raw: unknown) {
  const result: PermissionResult = { scope: "turn", permissions: {} };
  const lines: string[] = [];
  let unsupported = !record(raw);
  if (record(raw)) {
    if (raw.network != null && (!record(raw.network) || !onlyKeys(raw.network, ["enabled"]))) {
      unsupported = true;
    } else if (record(raw.network) && raw.network.enabled === true) {
      result.permissions.network = { enabled: true };
      lines.push("Network access");
    }
    const fs = raw.fileSystem ?? raw.file_system;
    if (fs != null) {
      const files: string[] = [];
      const fileSystem = readFiles(fs, files);
      if (!fileSystem) unsupported = true;
      else if (files.length) {
        result.permissions.fileSystem = fileSystem;
        lines.push(...files);
      }
    }
  }
  if (unsupported) result.permissions = {};
  return { result, lines, unsupported };
}
