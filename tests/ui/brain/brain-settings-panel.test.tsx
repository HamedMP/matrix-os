// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrainSettingsPanel } from "../../../packages/ui/src/brain/BrainSettingsPanel";
import type { BrainClient } from "../../../packages/ui/src/brain/brain-client";

void React;
const at = "2026-12-08T03:00:00.000Z";

function client(overrides: Partial<BrainClient> = {}): BrainClient {
  return {
    status: vi.fn().mockResolvedValue({ enabled: true, state: "ready", computerName: "Main computer", vaultPath: "~/brain", noteCount: 312, initialized: true, checkedAt: at }),
    index: vi.fn().mockResolvedValue({ mode: "polling", indexed: 310, limitReached: false }),
    settings: { get: vi.fn().mockResolvedValue({ paused: false, pausedAt: null, revision: 1 }), pause: vi.fn(), resume: vi.fn() },
    privacy: vi.fn().mockResolvedValue({ computerName: "Main computer", vaultPath: "~/brain", indexLocation: "owner_database", askRoute: null, googleDataToAskRoute: false, onboardingSendsSourceContent: false, paused: false }),
    ...overrides,
  } as unknown as BrainClient;
}

describe("BrainSettingsPanel", () => {
  afterEach(cleanup);
  it("lists the vault source with true counts, the index mode, Pause and the privacy facts", async () => {
    render(<BrainSettingsPanel client={client()} />);
    const source = await screen.findByText("Vault · ~/brain on Main computer");
    expect(source.closest(".ph-no-capture")).not.toBeNull();
    expect(screen.getByText(/312 notes · 310 indexed · checking for changes every 5 s/)).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Pause" })).toBeInTheDocument();
    expect(await screen.findByText("Ask isn't connected to an AI route.")).toBeInTheDocument();
  });
  it("shows allowlisted copy when Brain is unavailable", async () => {
    render(<BrainSettingsPanel client={client({ status: vi.fn().mockRejectedValue(Object.assign(new Error("x"), { code: "unavailable" })) })} />);
    expect((await screen.findAllByRole("alert"))[0]).toHaveTextContent("Brain isn't available right now.");
  });
});
