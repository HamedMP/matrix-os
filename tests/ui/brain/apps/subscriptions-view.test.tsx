// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "../../../../home/apps/brain-subscriptions/src/App";

const subscription = {
  id: "sub-1", name: "Netflix", amount_minor: 1399, currency: "EUR", cadence: "monthly",
  renews_on: "2099-12-14", used_on: null,
};

function attach(db: Record<string, unknown>) {
  Object.defineProperty(window, "MatrixOS", { configurable: true, value: { db } });
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "MatrixOS");
});

it("keeps a subscription draft open if the app bridge returns an unsuccessful save", async () => {
  const update = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
  attach({ find: vi.fn().mockResolvedValue([subscription]), update });
  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: /^(?:N\s*)?Netflix$/ }));
  const edit = screen.getByRole("form", { name: "Edit subscription" });
  fireEvent.change(within(edit).getByLabelText("Amount"), { target: { value: "15.99" } });
  await act(async () => { fireEvent.click(within(edit).getByRole("button", { name: "Save" })); });

  expect(within(edit).getByRole("alert")).toHaveTextContent("Couldn't save. Try again.");
  expect(within(edit).getByLabelText("Amount")).toHaveValue("15.99");
  expect(update).toHaveBeenCalledWith("subscriptions", "sub-1", expect.objectContaining({ amount_minor: 1599 }));

  await act(async () => { fireEvent.click(within(edit).getByRole("button", { name: "Save" })); });
  expect(screen.queryByRole("form", { name: "Edit subscription" })).not.toBeInTheDocument();
  expect(update).toHaveBeenCalledTimes(2);
});

it("offers a retry instead of an empty subscriptions state when the app bridge is absent", async () => {
  render(<App />);
  const error = await screen.findByRole("alert");
  expect(screen.queryByRole("heading", { name: "No subscriptions yet" })).not.toBeInTheDocument();
  attach({ find: vi.fn().mockResolvedValue([subscription]) });
  fireEvent.click(within(error).getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("button", { name: /^(?:N\s*)?Netflix$/ })).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
