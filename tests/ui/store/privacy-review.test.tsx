// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StorePublishDraftSchema, type StorePublishDraft, type StoreScrubFinding } from "../../../packages/contracts/src/store/index.js";
import { PrivacyReview } from "../../../packages/ui/src/store/PublishPrivacy.js";

afterEach(cleanup);

const done = { status: "done" as const, found: 1 };
function draft(findings: StoreScrubFinding[]): StorePublishDraft {
  return StorePublishDraftSchema.parse({
    id: "11111111-2222-4333-8444-555555555555", appSlug: "garden", revision: 3, step: "review",
    listing: { name: "Garden", category: "work", tagline: "Plan your garden", about: "", integrations: [] },
    analysis: { ok: true, filesAnalyzed: 1, notes: [] },
    scrub: { status: "done", filesTotal: 2, filesChecked: 2, chunk: 2, chunks: 2, currentDir: null, ai: "unavailable",
      rows: { clean_copy: done, personal: done, secret: done, sample: { status: "skipped", reason: "no_tables" }, private_file: done, credential: done } },
    findings, seenGroups: [], excludedFiles: [], visibility: "public", autoUpdate: true, submission: null,
    canSubmit: { ok: false, reason: "unresolved" }, updatedAt: "2026-12-08T00:00:00.000Z",
  });
}
const binary: StoreScrubFinding = {
  id: "a".repeat(24), kind: "private_file", ruleId: "binary.unchecked", file: "data.sqlite", line: 1, maskedBefore: "data.s…te", after: "not checked",
  confidence: "medium", state: "unseen", why: "Not checked: binary file. Keep it only if it holds nothing personal, or leave it out.",
};
const path: StoreScrubFinding = {
  id: "b".repeat(24), kind: "private_file", ruleId: "private.home-path", file: "src/photos.ts", line: 1, maskedBefore: "/home/…pg", after: "example path",
  confidence: "medium", state: "unseen", why: "A path on your computer.",
};

function show(findings: StoreScrubFinding[]) {
  const handlers = { onDecide: vi.fn(), onSeen: vi.fn(), onLeaveOut: vi.fn(), onCheckAgain: vi.fn(), onContinue: vi.fn() };
  render(<PrivacyReview draft={draft(findings)} busy={false} {...handlers} />);
  const row = (file: string) => screen.getByText(new RegExp(`^${file.replace(".", "\\.")}:`)).closest("li")!;
  return { handlers, row };
}

describe("privacy review: a binary file that was not checked (Codex P0)", () => {
  it("says the file was not checked and offers Keep or Leave the file out, never Remove", () => {
    const { handlers, row } = show([binary, path]);
    const item = within(row("data.sqlite"));
    expect(item.getByText("Not checked: binary file. Keep it only if it holds nothing personal, or leave it out.")).toBeTruthy();
    expect(item.queryByRole("button", { name: "Remove" })).toBeNull();
    fireEvent.click(item.getByRole("button", { name: "Keep" }));
    expect(handlers.onDecide).toHaveBeenCalledWith(binary, "kept");
    fireEvent.click(item.getByRole("button", { name: "Leave the file out" }));
    expect(handlers.onLeaveOut).toHaveBeenCalledWith("data.sqlite");
    // A finding Remove can rewrite keeps both choices.
    expect(within(row("src/photos.ts")).getByRole("button", { name: "Remove" })).toBeTruthy();
  });

  it("a kept binary file can still be left out, and is never switched to Remove", () => {
    const { handlers, row } = show([{ ...binary, state: "kept" }]);
    const item = within(row("data.sqlite"));
    expect(item.queryByRole("button", { name: "Remove" })).toBeNull();
    fireEvent.click(item.getByRole("button", { name: "Leave the file out" }));
    expect(handlers.onLeaveOut).toHaveBeenCalledWith("data.sqlite");
  });
});
