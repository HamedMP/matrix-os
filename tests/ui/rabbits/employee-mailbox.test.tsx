// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { EmployeeMailbox } from "../../../packages/ui/src/rabbits/EmployeeMailbox.js";
import { EmployeeInboxes } from "../../../home/apps/mail/src/ui/EmployeeInboxes.js";

HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
HTMLDialogElement.prototype.close ??= function () { this.open = false; };
afterEach(cleanup);
const address = "employee@example.org";
const message = { id: "1", subject: "Schedule", from: "Customer", text: "Thursday afternoon." };

it("keeps profile mail private and requires confirmation before revoking access", async () => {
  const update = vi.fn().mockResolvedValue({});
  const api = { state: vi.fn().mockResolvedValue({ binding: { address, send: true }, revision: 1 }),
    accounts: vi.fn(), identities: vi.fn(), update, inbox: vi.fn().mockResolvedValue({ messages: [message] }) };
  render(<EmployeeMailbox api={api} rabbitId="bot_test" name="Ada" />);
  expect((await screen.findByText(message.subject)).closest(".ph-no-capture")).toBeTruthy();
  fireEvent.click(screen.getByText("Revoke access"));
  const dialog = screen.getByRole("alertdialog");
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByText("Cancel"));
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Revoke access"));
  fireEvent.click(within(screen.getByRole("alertdialog")).getByText("Revoke access"));
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ selection: null, baseRevision: 1 }), expect.anything());
});

it("preserves expanded private messages while an employee inbox refreshes on focus", async () => {
  const pending = Promise.withResolvers<typeof message[]>();
  const employeeInbox = vi.fn().mockResolvedValueOnce([message]).mockReturnValueOnce(pending.promise);
  const employeeMailboxes = vi.fn().mockResolvedValue([{ rabbitId: "ada", name: "Ada", address, revision: 1 }]);
  render(<EmployeeInboxes bridge={{ employeeInbox, employeeMailboxes }}><p>Personal inbox</p></EmployeeInboxes>);
  fireEvent.click(await screen.findByRole("button", { name: /Ada/ }));
  const detail = (await screen.findByText(message.subject)).closest("details")!;
  detail.open = true;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(employeeInbox).toHaveBeenCalledTimes(2);
  expect(detail.isConnected && detail.open).toBe(true);
  expect(detail.closest(".ph-no-capture")).toBeTruthy();
  expect((screen.getByText("Refresh") as HTMLButtonElement).disabled).toBe(true);
  await act(async () => { pending.resolve([{ ...message, text: "Friday instead." }]); });
  expect(screen.getByText("Friday instead.").closest("details")).toBe(detail);
});

