import { randomUUID } from "node:crypto";
import React from "react";
import { JSDOM } from "jsdom";
import { expect, it, vi } from "vitest";
import { createBrainHarness, OWNER } from "../../gateway/brain/brain-test-support";
import { SourcesPanel } from "../../../packages/ui/src/brain/sources/SourcesPanel";
import { createSourcesClient } from "../../../packages/ui/src/brain/sources/sources-client";
import { googleContextOriginId } from "../../../packages/gateway/src/google-data/runtime/contexts";
import type { BrainGoogleSourcesPort } from "../../../packages/gateway/src/brain/sources/google";

it.each([
  { name: "Gmail", kind: "gmail", requiredScope: "Senders, subjects and dates (12 months)", pickedScope: "Receipts and renewals, to find subscriptions",
    scopes: { kind: "gmail", headers: false, receiptBodies: true, frequentContactBodies: false }, expectedRead: "users.messages.list" },
  { name: "Calendar", kind: "calendar", requiredScope: "Events on your primary calendar", pickedScope: "Events on your primary calendar",
    scopes: { kind: "calendar", events: true }, expectedRead: "events.list" },
] as const)("grants first $name consent only after the owner confirms the selected scopes", async ({ name, kind, requiredScope, pickedScope, scopes, expectedRead }) => {
  const connectionId = randomUUID();
  const consentId = randomUUID();
  const purpose = "brain_personal_index";
  let granted = false;
  const grant = vi.fn<BrainGoogleSourcesPort["grant"]>(async () => { granted = true; return true; });
  const read = vi.fn(async (_request: { method: string }) => ({ items: [], messages: [] }));
  const harness = await createBrainHarness({
    watchVault: false,
    installApps: false,
    googleSources: {
      resolve: async (subject) => subject.kind !== kind ? null : {
        connectionId, ownAddresses: [], accessGranted: granted, read,
        ...(granted ? {
          consentId,
          origin: { connectionId: googleContextOriginId(OWNER, connectionId, consentId), profileId: "fixture", profileRevision: 1, purpose },
          retention: { choice: "until", deadline: new Date(Date.now() + 60_000).toISOString(), decisionId: consentId },
        } : {}),
      },
      grant,
      revoke: async () => { throw new Error("Unexpected revocation in consent fixture"); },
    },
  });
  const dom = new JSDOM("<!doctype html><body></body>", { url: "http://localhost/" });
  try {
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("document", dom.window.document);
    dom.window.HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
    dom.window.HTMLDialogElement.prototype.close ??= function () { this.open = false; };
    const { render, within, fireEvent, cleanup, waitFor } = await import("@testing-library/react/pure");
    try {
      const writes: Array<{ path: string; input: unknown; status: number }> = [];
      const client = createSourcesClient(async (path, init) => {
        const response = await harness.request(path.slice("/api/brain".length), init);
        if (init?.method === "PUT") writes.push({ path, input: JSON.parse(String(init.body)), status: response.status });
        return response;
      });
      const panel = render(<SourcesPanel client={client} />);
      const row = within(await panel.findByRole("listitem", { name }));
      fireEvent.click(await row.findByRole("button", { name: `Connect ${name}` }));
      await row.findByText("Needs your consent");
      const source = (await client.list()).sources.find((entry) => entry.kind === kind)!;
      expect(source).toMatchObject({ status: "consent_required", scopes: null });

      const openScopeReview = async () => {
        fireEvent.click(row.getByRole("button", { name: "Review access" }));
        return within(await panel.findByRole("dialog", { name: `${name} access` }));
      };
      const initialReview = await openScopeReview();
      fireEvent.click(initialReview.getByRole("switch", { name: requiredScope }));
      expect((initialReview.getByRole("button", { name: "Allow reading" }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(initialReview.getByRole("button", { name: "Not now" }));
      await waitFor(() => expect(panel.queryByRole("dialog")).toBeNull());
      expect(grant).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      expect(writes).toEqual([]);

      const consent = await openScopeReview();
      if (kind === "gmail") {
        fireEvent.click(consent.getByRole("switch", { name: requiredScope }));
        fireEvent.click(consent.getByRole("switch", { name: pickedScope }));
      }
      fireEvent.click(consent.getByRole("button", { name: "Allow reading" }));
      await waitFor(() => expect(panel.queryByRole("dialog")).toBeNull());
      expect(writes).toEqual([{ path: `/api/brain/sources/${source.id}/consent`, input: { baseRevision: source.revision, scopes }, status: 200 }]);
      expect(grant).toHaveBeenCalledExactlyOnceWith({ ownerId: OWNER, kind, purpose, connectionId, scopes }, expect.any(AbortSignal));
      await vi.waitFor(() => expect(read).toHaveBeenCalledWith(expect.objectContaining({ method: expectedRead }), expect.any(AbortSignal)), { timeout: 4_000 });
      expect((await client.list()).sources.find((entry) => entry.kind === kind)).toMatchObject({ id: source.id, scopes });
    } finally {
      cleanup();
    }
  } finally {
    dom.window.close();
    vi.unstubAllGlobals();
    await harness.close();
  }
}, 30_000);
