// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import App from "../../../../home/apps/mail/src/App";
import { GMAIL_INBOX_LABEL, GMAIL_LABELS, GMAIL_THREAD_A_SUMMARY } from "../../office-accounts/mail/gmail-fixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps the inbox inert until the host turns on office, then shows the loaded inbox", async () => {
  let changed: (() => void) | undefined;
  const service = vi.fn(async (_service: string, action: string) => {
    switch (action) {
      case "list_labels": return { data: GMAIL_LABELS };
      case "get_label": return { data: GMAIL_INBOX_LABEL };
      case "list_threads_query": return { data: { threads: Array.from({ length: 25 }, (_, i) => ({ id: `t${i}` })) } };
      case "get_thread": {
        const id = `t${service.mock.calls.filter(([, name]) => name === "get_thread").length - 1}`;
        return { data: { ...GMAIL_THREAD_A_SUMMARY, id } };
      }
      default: throw new Error(`Unexpected action ${action}`);
    }
  });
  const bridge = {
    features: { office_v2: false },
    onFeaturesChange(listener: () => void) { changed = listener; return () => { changed = undefined; }; },
    capabilities: async () => ({ version: 1, integrations: true, ai: false }),
    integrations: async () => [{ service: "gmail", account_label: "owner@example.com", status: "active" }],
    service,
  };
  vi.stubGlobal("MatrixOS", bridge);
  render(<App />);
  expect(screen.getByText("Mail is coming soon")).toBeTruthy();
  expect(service).not.toHaveBeenCalled();
  await act(async () => { bridge.features.office_v2 = true; changed?.(); });
  const grid = await screen.findByRole("grid", { name: "Conversations" });
  expect(grid.getAttribute("aria-rowcount")).toBe("25");
  expect(screen.getAllByRole("row").length).toBeLessThan(25);
  expect(screen.getByText(/Up to date/).querySelector("time")).toBeTruthy();
});
