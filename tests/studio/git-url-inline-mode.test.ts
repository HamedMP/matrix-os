// Outcome (Hamed 14:4x, t14m): "Open folder… › From a Git URL" is the `git-url` mode of fid-shell's inline create row
// (inline-create.ts): an inline URL field that clones into a new folder where the + was clicked. No dialog.
// Faults detected: a malformed link reaching the host, the clone sent without the computer or parent the row was opened
// at, raw or long host text shown in the row, a thrown host error escaping the row, a cancelled row still cloning.
import { describe, expect, it, vi } from "vitest";
import { createGitUrlInlineMode, normalizeGitHubRepo, projectFolderName } from "../../packages/ui/src/studio/shell/git-url";

const place = { computerId: "computer:primary", parentFolder: "code" };
const signal = () => new AbortController().signal;

describe("normalizeGitHubRepo and projectFolderName", () => {
  it("accepts the forms people paste and names the folder after the repo", () => {
    for (const input of ["github.com/northwind/Billing-API", "https://github.com/northwind/Billing-API.git", "northwind/Billing-API"]) {
      expect(normalizeGitHubRepo(input)).toBe("https://github.com/northwind/Billing-API");
    }
    expect(normalizeGitHubRepo("gitlab.com/a/b")).toBeNull();
    expect(projectFolderName("Billing-API")).toBe("billing-api");
  });
});

describe("git-url inline mode", () => {
  it("is the picker-less Open folder… mode with a GitHub placeholder and a Cloning… busy label", () => {
    const mode = createGitUrlInlineMode({ clone: vi.fn() });
    expect(mode.id).toBe("git-url");
    expect(mode.label).toBe("From a Git URL");
    expect(mode.placeholder(place)).toBe("github.com/owner/repo");
    expect(mode.busyLabel).toBe("Cloning…");
  });

  it("validates before anything is sent", async () => {
    const clone = vi.fn();
    const mode = createGitUrlInlineMode({ clone });
    expect(mode.validate?.("gitlab.com/a/b", place)).toBe("Use a GitHub link like github.com/owner/repo.");
    expect(mode.validate?.("northwind/billing-api", place)).toBeNull();
    expect(await mode.submit("not a repo", place, signal())).toEqual({ ok: false, error: "Use a GitHub link like github.com/owner/repo." });
    expect(clone).not.toHaveBeenCalled();
  });

  it("clones the normalized link into a folder named after the repo, at the row's computer and parent", async () => {
    const clone = vi.fn(async () => ({ ok: true as const, folder: "code/billing-api" }));
    const mode = createGitUrlInlineMode({ clone });
    const abort = signal();
    expect(await mode.submit(" https://github.com/northwind/Billing-API.git ", place, abort)).toEqual({ ok: true, folder: "code/billing-api" });
    expect(clone).toHaveBeenCalledWith({ url: "https://github.com/northwind/Billing-API", name: "billing-api", computerId: "computer:primary", parentFolder: "code" }, abort);
  });

  it("shows short host copy, falls back for long text or a thrown error, and never clones after the row is cancelled", async () => {
    const clone = vi.fn(async () => ({ ok: false as const, message: "GitHub isn't connected on this computer." }));
    const mode = createGitUrlInlineMode({ clone });
    expect(await mode.submit("northwind/private", place, signal())).toEqual({ ok: false, error: "GitHub isn't connected on this computer." });
    clone.mockResolvedValueOnce({ ok: false, message: "x".repeat(400) });
    expect(await mode.submit("northwind/private", place, signal())).toEqual({ ok: false, error: "Couldn't clone the repository. Try again." });
    clone.mockRejectedValueOnce(new Error("ECONNRESET /home/matrix"));
    expect(await mode.submit("northwind/private", place, signal())).toEqual({ ok: false, error: "Couldn't clone the repository. Try again." });
    const cancelled = new AbortController();
    cancelled.abort();
    clone.mockClear();
    expect(await mode.submit("northwind/private", place, cancelled.signal)).toEqual({ ok: false, error: "Cancelled." });
    expect(clone).not.toHaveBeenCalled();
  });
});
