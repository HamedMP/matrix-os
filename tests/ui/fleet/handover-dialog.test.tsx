// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Handover, HandoverPreview } from "../../../packages/contracts/src/index.js";
import { canSubmitHandover, handoverChecklist, handoverProgress } from "../../../packages/ui/src/fleet/handover-model.js";
import { HandoverDialog } from "../../../packages/ui/src/fleet/HandoverDialog.js";
import { createTeamClient, type TeamTransport } from "../../../packages/ui/src/team/team-client.js";

afterEach(cleanup);
Element.prototype.scrollIntoView = vi.fn();
Element.prototype.hasPointerCapture = vi.fn(() => false);
Element.prototype.setPointerCapture = vi.fn();
Element.prototype.releasePointerCapture = vi.fn();
HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.open = false; };

const org = "org_2acme0000000000000000001";
const rosa = "user_rosa00000000000000000";
const preview: HandoverPreview = {
  organizationName: "Acme Studio", candidates: [{ actorId: rosa, name: "Rosa Martin" }], computers: 24, templates: 1, blockedReason: null, latest: null,
};
const completed: Handover = {
  handoverId: "6f1d2a4e-8a1b-4c5d-9e0f-1a2b3c4d5e6f", state: "completed", toActorId: rosa, toName: "Rosa Martin", keepReadonly: true,
  readonlyUntil: "2027-01-07T06:00:00.000Z",
  steps: [
    { step: "computers", state: "done", count: 24 }, { step: "templates", state: "done", count: 1 },
    { step: "integrations", state: "done", count: 0, notTracked: true }, { step: "engagement", state: "done" },
  ],
};

async function fillForm() {
  fireEvent.keyDown(await screen.findByRole("combobox", { name: "New owner" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("option", { name: "Rosa Martin · Admin" }));
  fireEvent.click(screen.getByRole("switch", { name: "Keep read-only access for 30 days" }));
  fireEvent.change(screen.getByLabelText("Type the org name to confirm"), { target: { value: "Acme Studio" } });
}

describe("handover model (23.7)", () => {
  it("states empty sets plainly and never claims integrations moved", () => {
    expect(handoverChecklist({ ...preview, computers: 0, templates: 0 })).toEqual([
      "No computers held by you to move", "No templates to copy", "Integrations: reconnect any you set up under your own accounts", "Billing stays with Acme Studio",
    ]);
    expect(handoverProgress(completed).map((step) => step.label)).toEqual([
      "Computers · 24 moved", "Templates · 1 moved", "Integrations · not tracked by Matrix yet", "Your access · read-only for 30 days",
    ]);
  });

  it("needs a listed admin and the exact org name", () => {
    expect(canSubmitHandover({ preview, toActorId: rosa, confirmName: "Acme Studio " })).toBe(true);
    expect(canSubmitHandover({ preview, toActorId: rosa, confirmName: "acme studio" })).toBe(false);
    expect(canSubmitHandover({ preview, toActorId: "user_theo00000000000000000", confirmName: "Acme Studio" })).toBe(false);
    expect(canSubmitHandover({ preview: { ...preview, blockedReason: "Move billing to the customer first" }, toActorId: rosa, confirmName: "Acme Studio" })).toBe(false);
  });
});

describe("handover dialog", () => {
  it("enables Hand over only once the form is complete, and retries with the same key after a pause", async () => {
    const posts: unknown[] = [];
    const transport: TeamTransport = async (method, _path, body) => {
      if (method === "GET") return { status: 200, body: preview };
      posts.push(body);
      return posts.length === 1 ? { status: 503, body: { error: "Handover paused. It resumes on its own shortly." } } : { status: 200, body: completed };
    };
    const onDone = vi.fn();
    render(<HandoverDialog client={createTeamClient(transport)} organizationId={org} onClose={vi.fn()} onDone={onDone} />);
    expect(await screen.findByText("Hand over Acme Studio")).toBeTruthy();
    const submit = screen.getByRole("button", { name: "Hand over and leave" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    await fillForm();
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    expect((await screen.findByRole("alert")).textContent).toBe("Handover paused. It resumes on its own shortly.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Integrations · not tracked by Matrix yet")).toBeTruthy();
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(posts).toHaveLength(2);
    expect(posts[0]).toMatchObject({ toActorId: rosa, keepReadonly: true, confirmName: "Acme Studio" });
    expect((posts[0] as { idempotencyKey: string }).idempotencyKey).toBe((posts[1] as { idempotencyKey: string }).idempotencyKey);
  });

  it("shows why a handover is blocked and keeps the button disabled", async () => {
    const transport: TeamTransport = async () => ({ status: 200, body: { ...preview, blockedReason: "Move billing to the customer first" } });
    render(<HandoverDialog client={createTeamClient(transport)} organizationId={org} onClose={vi.fn()} />);
    expect((await screen.findByRole("alert")).textContent).toBe("Move billing to the customer first");
    await fillForm();
    expect((screen.getByRole("button", { name: "Hand over and leave" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
