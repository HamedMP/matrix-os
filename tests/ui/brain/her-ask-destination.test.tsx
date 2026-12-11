// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { studioTabKey } from "@matrix-os/contracts/studio";
import { BrainSurface } from "../../../packages/ui/src/brain/BrainSurface";
import { createBrainClient } from "../../../packages/ui/src/brain/brain-client";
import { brainAskTabRef, brainAskRequest } from "../../../packages/ui/src/brain/studio-registration";

void React;
afterEach(cleanup);

it("selects Ask again on the same Brain surface after a new completion invocation", async () => {
  const client = createBrainClient({ fetch: async (path) => {
    switch (path) {
      case "/api/brain/status": return Response.json({ enabled: true, state: "ready", computerName: "Main computer", vaultPath: "~/brain", noteCount: 0, initialized: true, checkedAt: "2026-12-10T12:00:00Z" });
      case "/api/brain/vault/tree?dir=": return Response.json({ dir: "", entries: [], nextCursor: null });
      case "/api/brain/index": return Response.json({ mode: "native", indexed: 0, limitReached: false });
      case "/api/brain/settings": return Response.json({ paused: false, pausedAt: null, revision: 1 });
      case "/api/brain/onboarding": return Response.json({ session: null });
      default: throw new Error(`Unexpected request ${path}`);
    }
  } });
  const first = brainAskTabRef("computer:build");
  const destination = (request: ReturnType<typeof brainAskTabRef>) => (
    <BrainSurface client={client} computerName="Main computer" openAskRequest={brainAskRequest(request)} />
  );
  const view = render(destination(first));
  expect(await screen.findByRole("textbox", { name: "Ask your brain" })).toBeVisible();
  const sidebar = screen.getByRole("navigation", { name: "Brain views" });
  fireEvent.click(within(sidebar).getByRole("button", { name: /^Search/ }));
  expect(screen.getByRole("textbox", { name: "Search your brain" })).toBeVisible();
  view.rerender(destination(first));
  expect(screen.getByRole("textbox", { name: "Search your brain" })).toBeVisible();
  const second = brainAskTabRef("computer:build");
  expect(studioTabKey(second)).toBe(studioTabKey(first));
  view.rerender(destination(second));
  expect(await screen.findByRole("textbox", { name: "Ask your brain" })).toBeVisible();
  expect(screen.getByRole("navigation", { name: "Brain views" })).toBe(sidebar);
});
