import React from "react";
import { JSDOM } from "jsdom";
import { expect, it, vi } from "vitest";
import { createBrainHarness } from "../../gateway/brain/brain-test-support";
import { SourcesPanel } from "../../../packages/ui/src/brain/sources/SourcesPanel";
import { createSourcesClient } from "../../../packages/ui/src/brain/sources/sources-client";
import { googleContextOriginId } from "../../../packages/gateway/src/google-data/runtime/contexts";

it("offers an owner action to grant first consent after connecting each eligible source", async () => {
  const read = vi.fn(async () => ({}));
  const grant = vi.fn(async () => true);
  const harness = await createBrainHarness({
    watchVault: false,
    installApps: false,
    googleSources: {
      resolve: async ({ ownerId, purpose }) => {
        const connectionId = "44db5700-d7b0-49d5-9541-dd4bfaa96e50";
        const consentId = "17bf5ee3-21b8-4ac2-8c89-e18b770feba6";
        return { connectionId, consentId, ownAddresses: [], accessGranted: grant.mock.calls.length > 0, read,
          origin: { connectionId: googleContextOriginId(ownerId, connectionId, consentId), profileId: "fixture", profileRevision: 1, purpose },
          retention: { choice: "until", deadline: new Date(Date.now() + 600_000).toISOString(), decisionId: consentId },
        };
      },
      grant,
      revoke: async () => undefined,
    },
  });
  const dom = new JSDOM("<!doctype html><body></body>", { url: "http://localhost/" });
  try {
    dom.window.HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
    dom.window.HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("document", dom.window.document);
    const { render, within, fireEvent, cleanup, waitFor } = await import("@testing-library/react/pure");
    try {
      const client = createSourcesClient((path, init) => harness.request(path.slice("/api/brain".length), init));
      const panel = render(<SourcesPanel client={client} />);
      for (const [kind, name] of [["gmail", "Gmail"], ["calendar", "Calendar"]] as const) {
        const row = within(await panel.findByRole("listitem", { name }));
        fireEvent.click(await row.findByRole("button", { name: `Connect ${name}` }));
        await row.findByText("Needs your consent");
        const source = (await client.list()).sources.find((entry) => entry.kind === kind);
        expect(source).toMatchObject({ status: "consent_required", scopes: null });
        const before = grant.mock.calls.length;
        const review = await row.findByRole("button", { name: "Review access" });
        const dialogName = `${name} access`;
        fireEvent.click(review);
        const initialDialog = await panel.findByRole("dialog", { name: dialogName });
        expect(initialDialog.tagName).toBe("DIALOG");
        expect(initialDialog.hasAttribute("open")).toBe(true);
        fireEvent(initialDialog, new dom.window.Event("cancel", { cancelable: true }));
        await waitFor(() => expect(panel.queryByRole("dialog", { name: dialogName })).toBeNull());
        expect(grant).toHaveBeenCalledTimes(before);
        fireEvent.click(review);
        const dialog = within(await panel.findByRole("dialog", { name: dialogName }));
        if (kind === "gmail") {
          fireEvent.click(dialog.getByRole("switch", { name: /Receipts and renewals/ }));
        }
        expect(grant).toHaveBeenCalledTimes(before);
        if (kind === "gmail") expect(read).not.toHaveBeenCalled();
        fireEvent.click(dialog.getByRole("button", { name: "Allow reading" }));
        await row.findByRole("button", { name: "Forget " + name });
        await waitFor(async () => expect((await client.list()).sources.find(s => s.kind === kind)?.scopes).toEqual(
          kind === "gmail" ? { kind, headers: true, receiptBodies: true, frequentContactBodies: false } : { kind, events: true },
        ));
      }
      expect(grant).toHaveBeenCalledTimes(2);
    } finally {
      cleanup();
    }
  } finally {
    dom.window.close();
    vi.unstubAllGlobals();
    await harness.close();
  }
}, 30_000);
