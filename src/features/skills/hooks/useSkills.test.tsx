// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppServerEvent, WorkspaceInfo } from "../../../types";
import { getSkillsList } from "../../../services/tauri";
import { subscribeAppServerEvents } from "../../../services/events";
import { useSkills } from "./useSkills";

vi.mock("../../../services/tauri", () => ({
  getSkillsList: vi.fn(),
}));

vi.mock("../../../services/events", () => ({
  subscribeAppServerEvents: vi.fn(),
}));

const workspace: WorkspaceInfo = {
  id: "workspace-1",
  name: "Workspace One",
  path: "/tmp/workspace-one",
  connected: true,
  settings: { sidebarCollapsed: false },
};

let listener: ((event: AppServerEvent) => void) | null = null;
const unlisten = vi.fn();

beforeEach(() => {
  listener = null;
  unlisten.mockReset();
  vi.mocked(subscribeAppServerEvents).mockImplementation((cb) => {
    listener = cb;
    return unlisten;
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("useSkills", () => {
  it("refreshes skills on canonical codex/event/skills_update_available notifications", async () => {
    vi.mocked(getSkillsList)
      .mockResolvedValueOnce({ result: { skills: [{ name: "first", path: "/skills/first" }] } })
      .mockResolvedValueOnce({
        result: {
          skills: [
            { name: "first", path: "/skills/first" },
            { name: "second", path: "/skills/second" },
          ],
        },
      });

    const { result } = renderHook(() => useSkills({ activeWorkspace: workspace }));

    await waitFor(() => {
      expect(getSkillsList).toHaveBeenCalledTimes(1);
      expect(result.current.skills.map((skill) => skill.name)).toEqual(["first"]);
    });

    act(() => {
      listener?.({
        workspace_id: "workspace-1",
        message: {
          method: "codex/event/skills_update_available",
        },
      });
    });

    await waitFor(() => {
      expect(getSkillsList).toHaveBeenCalledTimes(2);
      expect(result.current.skills.map((skill) => skill.name)).toEqual(["first", "second"]);
    });
  });

  it("ignores non-canonical direct skills update methods", async () => {
    vi.mocked(getSkillsList).mockResolvedValueOnce({
      result: { skills: [{ name: "first", path: "/skills/first" }] },
    });

    const { result } = renderHook(() => useSkills({ activeWorkspace: workspace }));

    await waitFor(() => {
      expect(getSkillsList).toHaveBeenCalledTimes(1);
      expect(result.current.skills.map((skill) => skill.name)).toEqual(["first"]);
    });

    act(() => {
      listener?.({
        workspace_id: "workspace-1",
        message: { method: "skills/updateAvailable" },
      });
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getSkillsList).toHaveBeenCalledTimes(1);
    expect(result.current.skills.map((skill) => skill.name)).toEqual(["first"]);
  });

  it("ignores skills update events from other workspaces", async () => {
    vi.mocked(getSkillsList).mockResolvedValue({
      result: { skills: [{ name: "first", path: "/skills/first" }] },
    });

    renderHook(() => useSkills({ activeWorkspace: workspace }));

    await waitFor(() => {
      expect(getSkillsList).toHaveBeenCalledTimes(1);
    });

    act(() => {
      listener?.({
        workspace_id: "workspace-2",
        message: {
          method: "codex/event/skills_update_available",
        },
      });
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getSkillsList).toHaveBeenCalledTimes(1);
  });
});

function bucket(cwd: string, name: string) {
  return { cwd, skills: [{ name, path: cwd + "/SKILL.md" }], errors: [] };
}

it("switches A → B → A without merging buckets or accepting stale responses", async () => {
  const b = { ...workspace, id: "b", path: "C:/Project/B" };
  const replies: ((data: unknown) => void)[] = [];
  vi.mocked(getSkillsList).mockImplementation(
    () => new Promise((resolve) => replies.push(resolve)),
  );
  const { result, rerender } = renderHook((activeWorkspace) => useSkills({ activeWorkspace }), {
    initialProps: workspace,
  });
  rerender(b);
  expect(getSkillsList).toHaveBeenLastCalledWith("b");
  await act(async () =>
    replies[1]({
      result: { data: [bucket(workspace.path, "a"), bucket("c:\\project\\b\\", "b")] },
    }),
  );
  expect(result.current.skills.map((s) => s.name)).toEqual(["b"]);
  rerender(workspace);
  expect(result.current.skills).toEqual([]);
  await act(async () => replies[2]({ result: { data: [bucket(workspace.path + "/", "latest")] } }));
  await act(async () => replies[0]({ result: { data: [bucket(workspace.path, "stale")] } }));
  expect(result.current.skills.map((s) => s.name)).toEqual(["latest"]);
  expect(vi.mocked(getSkillsList).mock.calls.map((call) => call[0])).toEqual([
    workspace.id,
    "b",
    workspace.id,
  ]);
});

it("refreshes during an outstanding request and clears missing, empty and errored lists", async () => {
  const onDebug = vi.fn();
  let finish!: (data: unknown) => void;
  vi.mocked(getSkillsList)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce({ result: { data: [bucket(workspace.path, "fresh")] } })
    .mockResolvedValueOnce({ result: { data: [bucket("/elsewhere", "wrong")] } })
    .mockResolvedValueOnce({ result: { data: [] } })
    .mockResolvedValueOnce({ error: { message: "scan failed" } });
  const { result } = renderHook(() => useSkills({ activeWorkspace: workspace, onDebug }));
  await act(async () => {
    listener?.({ workspace_id: "", message: { method: "skills/changed", params: {} } });
    finish({ result: { data: [bucket(workspace.path, "old")] } });
  });
  expect(result.current.skills.map((s) => s.name)).toEqual(["fresh"]);
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await result.current.refreshSkills();
    });
    expect(result.current.skills).toEqual([]);
  }
  expect(onDebug).toHaveBeenCalledWith(
    expect.objectContaining({ source: "error", payload: "scan failed" }),
  );
  expect(getSkillsList).toHaveBeenCalledTimes(5);
});
