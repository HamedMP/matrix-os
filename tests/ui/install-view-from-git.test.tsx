// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ViewInstallPreviewSchema } from "@matrix-os/contracts/view-registry";
import { InstallViewFromGit } from "../../packages/ui/src/views-plugins";

afterEach(cleanup);
const preview = ViewInstallPreviewSchema.parse({
  previewId: `vip_${"a".repeat(24)}`, expiresAt: "2026-12-08T07:00:00.000Z", app: "agents-first", title: "Agents first", publisher: "nima-dev",
  version: "1.0.0", sha: "0".repeat(40), digest: "f".repeat(64), views: [{ id: "view:agents-first.main", title: "Agents first" }],
  permissions: [{ scope: "terminal.list", title: "See terminal names and status", risky: false }, { scope: "terminal.control", title: "Type into terminals", risky: true }],
});

describe("Install from Git URL (21.4)", () => {
  // Fault: a risky permission is granted without the owner turning it on.
  it("starts ordinary permissions on and risky ones off, and installs exactly what is ticked", async () => {
    const onPreview = vi.fn().mockResolvedValue(preview);
    const onInstall = vi.fn().mockResolvedValue({ app: "agents-first", views: ["view:agents-first.main"], sha: preview.sha, scopes: ["terminal.list"] });
    const onInstalled = vi.fn();
    render(<InstallViewFromGit onPreview={onPreview} onInstall={onInstall} onInstalled={onInstalled} />);
    fireEvent.change(screen.getByLabelText("Git URL"), { target: { value: "https://github.com/acme/agents-first" } });
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(screen.getByLabelText("Permissions")).toBeTruthy());
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((box) => box.checked)).toEqual([true, false]);
    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    await waitFor(() => expect(onInstalled).toHaveBeenCalled());
    expect(onInstall).toHaveBeenCalledWith(preview.previewId, ["terminal.list"]);
    expect(screen.getByRole("status").textContent).toContain("Installed Agents first");
  });

  it("refuses to check a non-allowlisted URL and shows a failure message", async () => {
    const onPreview = vi.fn().mockRejectedValue(new Error("That request isn't valid"));
    render(<InstallViewFromGit onPreview={onPreview} onInstall={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Git URL"), { target: { value: "https://evil.example/a/b" } });
    expect((screen.getByRole("button", { name: "Check" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Git URL"), { target: { value: "https://github.com/a/b" } });
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("That request isn't valid"));
  });

  it("Cancel installs nothing (E8)", async () => {
    const onInstall = vi.fn();
    render(<InstallViewFromGit onPreview={vi.fn().mockResolvedValue(preview)} onInstall={onInstall} />);
    fireEvent.change(screen.getByLabelText("Git URL"), { target: { value: "https://github.com/acme/agents-first" } });
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onInstall).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Permissions")).toBeNull();
  });
});

describe("Uninstall with Undo (E5)", () => {
  it("uninstalls a sandboxed view and offers Undo; built-ins have no Uninstall", async () => {
    const { InstalledViews } = await import("../../packages/ui/src/views-plugins");
    const undo = vi.fn().mockResolvedValue(undefined);
    const onUninstall = vi.fn().mockResolvedValue({ undo });
    const views = { excluded: [], items: [
      { id: "studio", title: "Studio", description: "d", icon: "app", tier: "builtin", publisher: "Matrix", publisherVerified: true, version: "1.0.0", enabled: true, isDefault: true, permissions: [], state: "ready", skin: false },
      { id: "view:agents-first.main", title: "Agents first", description: "d", icon: "app", tier: "sandboxed", publisher: "nima-dev", publisherVerified: false, version: "1.0.0", enabled: true, isDefault: false, permissions: [], state: "ready", skin: false },
    ] } as const;
    render(<InstalledViews views={views as never} onToggle={vi.fn()} onUninstall={onUninstall} />);
    expect(screen.queryByRole("button", { name: "Uninstall Studio" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Uninstall Agents first" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Uninstalled Agents first."));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(undo).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Undo" })).toBeNull());
  });
});
