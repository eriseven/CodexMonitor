import { describe, expect, it } from "vitest";
import { canRememberCommand, permissionApproval } from "./permissionApproval";

describe("turn permissions", () => {
  it("does not elevate limited network access or remember escalations", () => {
    const network = { enabled: true, domains: ["example.invalid"] };
    expect(permissionApproval({ network }).result.permissions).toEqual({});
    const method = "item/commandExecution/requestApproval";
    expect(canRememberCommand({ method, params: { additionalPermissions: { network } } })).toBe(
      false,
    );
    expect(canRememberCommand({ method, params: { kind: "writeStdin" } })).toBe(false);
  });

  it("only projects requested network and legacy path grants", () => {
    const fileSystem = { read: ["/tmp/a"], write: null };
    expect(
      permissionApproval({ network: { enabled: true }, fileSystem, admin: true }).result,
    ).toEqual({ scope: "turn", permissions: { network: { enabled: true }, fileSystem } });
    expect(permissionApproval({ network: { enabled: null }, fileSystem: null }).result).toEqual({
      scope: "turn",
      permissions: {},
    });
  });

  it("preserves deny entries and never falls back to legacy paths for an invalid entry", () => {
    const fileSystem = {
      entries: [
        {
          access: "read",
          path: { type: "special", value: { kind: "project_roots", subpath: null } },
        },
        { access: "deny", path: { type: "glob_pattern", pattern: "**/.private" } },
      ],
      globScanMaxDepth: 2,
      read: null,
      write: null,
    };
    expect(permissionApproval({ fileSystem }).result.permissions.fileSystem).toEqual(fileSystem);
    const invalid = permissionApproval({
      fileSystem: {
        ...fileSystem,
        write: ["/"],
        entries: [...fileSystem.entries, { access: "unknown" }],
      },
    });
    expect(invalid.unsupported).toBe(true);
    expect(invalid.result.permissions).toEqual({});
  });
});
