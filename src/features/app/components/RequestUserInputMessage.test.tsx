// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RequestUserInputMessage } from "./RequestUserInputMessage";

afterEach(cleanup);

it("masks secrets, resets on switching and clears them on submit", () => {
  const sentinel = " fake-only-secret-104 ";
  const request = {
    workspace_id: "w",
    request_id: 0,
    params: {
      thread_id: "t",
      turn_id: "turn",
      item_id: "item",
      questions: [
        { id: "secret", header: "", question: "Password", isSecret: true },
        { id: "name", header: "", question: "Name" },
      ],
    },
  };
  const onSubmit = vi.fn();
  const props = { activeThreadId: "t", requests: [request], onSubmit };
  const { rerender } = render(<RequestUserInputMessage {...props} />);
  const password = () => screen.getByLabelText("Password") as HTMLInputElement;
  expect(password().type).toBe("password");
  fireEvent.change(password(), { target: { value: sentinel } });
  rerender(<RequestUserInputMessage {...props} requests={[{ ...request, request_id: "0" }]} />);
  expect(password().value).toBe("");
  fireEvent.change(password(), { target: { value: sentinel } });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Alice" } });
  fireEvent.click(screen.getByText("Submit"));
  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ request_id: "0" }), {
    answers: { secret: { answers: [sentinel] }, name: { answers: ["Alice"] } },
  });
  expect(password().value).toBe("");
  rerender(<RequestUserInputMessage {...props} requests={[]} />);
  expect(screen.queryByLabelText("Password")).toBeNull();
});
