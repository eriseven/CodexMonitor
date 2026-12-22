// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { getExperimentalFeatureList } from "@services/tauri";
import { useRuntimeFeatures } from "./useRuntimeFeatures";

vi.mock("@services/tauri", () => ({ getExperimentalFeatureList: vi.fn() }));
const list = vi.mocked(getExperimentalFeatureList);
const apps = { name: "apps", stage: "stable", enabled: false, defaultEnabled: true };

it("paginates and ignores responses across hosts, disconnects and workspace changes", async () => {
  let finish!: (value: unknown) => void;
  list
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce({ result: { data: [apps], nextCursor: "next" } })
    .mockResolvedValueOnce({ data: [apps, { ...apps, name: "multi_agent_v2" }] });
  const { result, rerender } = renderHook(
    ({ id, host }: { id: string | null; host: string }) => useRuntimeFeatures(id, host),
    { initialProps: { id: "one" as string | null, host: "local" } },
  );
  rerender({ id: "one", host: "remote" });
  await waitFor(() => expect(result.current.features).toHaveLength(2));
  expect(list).toHaveBeenLastCalledWith("one", "next", 100);
  await act(async () => finish({ data: [{ ...apps, enabled: true }] }));
  expect(result.current.features[0].enabled).toBe(false);
  rerender({ id: null, host: "remote" });
  expect(result.current.features).toEqual([]);
  list.mockResolvedValueOnce({ error: { message: "failed" } });
  rerender({ id: "two", host: "remote" });
  await waitFor(() => expect(result.current.error).toBeTruthy());
  expect(result.current.features).toEqual([]);
  list.mockResolvedValueOnce({ data: [{ ...apps, enabled: true }] });
  rerender({ id: null, host: "remote" });
  rerender({ id: "two", host: "remote" });
  await waitFor(() => expect(result.current.features[0]?.enabled).toBe(true));
});
