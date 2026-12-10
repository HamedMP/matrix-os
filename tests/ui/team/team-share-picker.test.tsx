// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TeamSharePicker } from "../../../packages/ui/src/team/TeamSharePicker.js";

const organization = { id: "org_acme", name: "Acme" };
const folder = { kind: "folder", id: "folder-web", runtimeId: "vps-owner-1", version: "4", name: "web", computerName: "Studio VM",
  path: "~/code/kiki/packages/web" } as const;
const members = [{ actorId: "user_riley", displayName: "Riley Hart" }, { actorId: "user_morgan", displayName: "Morgan Bell" }];

afterEach(cleanup);

describe("Studio Team Share picker", () => {
  it("starts with Viewer and submits only the explicitly selected people and exact root", async () => {
    const onConfirm = vi.fn(async () => {});
    render(<TeamSharePicker organization={organization} resource={folder} members={members} ready onConfirm={onConfirm} />);

    expect(screen.getByRole("radio", { name: "Viewer" }).getAttribute("aria-checked")).toBe("true");
    const share = screen.getByRole("button", { name: "Share" }) as HTMLButtonElement;
    expect(share.disabled).toBe(true);
    expect(screen.getByRole("heading", { name: "Share web" })).toBeTruthy();
    expect(screen.getByText(/Access to parent and sibling folders stays as it is/)).toBeTruthy();
    expect(screen.getByText(folder.path).getAttribute("title")).toBe(folder.path);
    expect(screen.getByText("Studio VM · Acme")).toBeTruthy();

    fireEvent.click(screen.getByRole("checkbox", { name: "Riley Hart" }));
    expect(screen.getByRole("button", { name: "Share with 1 person" })).toBe(share);
    fireEvent.click(screen.getByRole("checkbox", { name: "Morgan Bell" }));
    expect(screen.getByRole("button", { name: "Share with 2 people" })).toBe(share);
    fireEvent.click(screen.getByRole("checkbox", { name: "Morgan Bell" }));
    expect(screen.getByRole("button", { name: "Share with 1 person" })).toBe(share);
    fireEvent.click(share);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith({
      organizationId: organization.id,
      resource: { kind: "folder", id: folder.id, runtimeId: folder.runtimeId, version: folder.version },
      role: "viewer", audience: { kind: "people", actorIds: ["user_riley"] },
    }));
    expect(await screen.findByText("Shared")).toBeTruthy();
  });

  it("requires explicit team selection and blocks edits until authority is ready", async () => {
    const onConfirm = vi.fn(async () => {});
    const terminal = { ...folder, kind: "terminal", id: "deploy-watch", name: "deploy-watch" } as const;
    const picker = render(<TeamSharePicker organization={organization} resource={terminal} members={members} ready={false} onConfirm={onConfirm} />);
    expect((screen.getByRole("button", { name: "Share" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Link sharing is off for terminals/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Full shell access on Studio VM" })).toBeTruthy();
    expect(screen.getByText(/Viewers see all output, including any secrets printed/)).toBeTruthy();

    picker.rerender(<TeamSharePicker organization={organization} resource={terminal} members={members} ready onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("radio", { name: "Everyone in Acme" }));
    fireEvent.click(screen.getByRole("radio", { name: "Editor" }));
    expect(screen.getByText(/same permissions as the shell user/)).toBeTruthy();
    const share = screen.getByRole("button", { name: "Share with everyone in Acme" }) as HTMLButtonElement;
    expect(share.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /allow everyone in Acme to run commands/i }));
    fireEvent.click(share);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({
      audience: { kind: "organization" }, role: "editor",
    })));
  });

  it("discards audience and role when the exact resource version changes", () => {
    const onConfirm = vi.fn(async () => {});
    const picker = render(<TeamSharePicker organization={organization} resource={folder} members={members} ready onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("radio", { name: "Everyone in Acme" }));
    fireEvent.click(screen.getByRole("radio", { name: "Editor" }));
    picker.rerender(<TeamSharePicker organization={organization} resource={{ ...folder, version: "5" }} members={members} ready onConfirm={onConfirm} />);
    expect(screen.getByRole("radio", { name: "Viewer" }).getAttribute("aria-checked")).toBe("true");
    expect((screen.getByRole("button", { name: "Share" }) as HTMLButtonElement).disabled).toBe(true);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("keeps the selection when the owner goes back from the review step", async () => {
    const onConfirm = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new DOMException("Back", "AbortError"))
      .mockResolvedValueOnce(undefined);
    render(<TeamSharePicker organization={organization} resource={folder} members={members} ready onConfirm={onConfirm} />);

    fireEvent.click(screen.getByRole("checkbox", { name: "Riley Hart" }));
    const share = screen.getByRole("button", { name: "Share with 1 person" }) as HTMLButtonElement;
    fireEvent.click(share);
    await waitFor(() => expect(share.disabled).toBe(false));
    expect(screen.getByRole("checkbox", { name: "Riley Hart" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(share);
    expect(await screen.findByText("Shared")).toBeTruthy();
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it.each([["code/kiki", "~/code/kiki"], ["/home/user/kiki", "/home/user/kiki"], ["", "~"]])(
    "shows the full display path for %s",
    (path, display) => {
      render(<TeamSharePicker organization={organization} resource={{ ...folder, path }} members={members}
        ready onConfirm={vi.fn(async () => {})} />);
      expect(screen.getByTitle(display).textContent).toBe(display);
    },
  );
});
