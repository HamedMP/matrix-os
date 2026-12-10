// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { chooseOption } from "./select-support.js";
import { EmployeeMailbox } from "../../../packages/ui/src/rabbits/EmployeeMailbox.js";
import { EmployeeInboxes } from "../../../home/apps/mail/src/ui/EmployeeInboxes.js";

HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
HTMLDialogElement.prototype.close ??= function () { this.open = false; };
afterEach(cleanup);
const address = "employee@example.org";
const message = { id: "1", subject: "Schedule", from: "Customer", text: "Thursday afternoon." };

it("delegates the chosen verified alias and send permission from the profile", async () => {
  const account = { key: "a".repeat(32), service: "microsoft_outlook", label: "Support" };
  const api = { state: vi.fn().mockResolvedValue({ binding: null, revision: 0 }), inbox: vi.fn(),
    accounts: vi.fn().mockResolvedValue({ accounts: [account] }), update: vi.fn().mockResolvedValue({}),
    identities: vi.fn().mockResolvedValue({ primary: "primary@example.org", addresses: ["primary@example.org", address] }) };
  render(<EmployeeMailbox api={api} name="Ada" rabbitId="bot_test" organizationId="org_support" />);
  await screen.findByRole("combobox", { name: "Connected account" });
  await chooseOption("Connected account", "Support · Microsoft 365");
  fireEvent.click(await screen.findByText("Allow sending with my approval"));
  expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByRole("button", { name: "About Microsoft 365 aliases" })).toBeNull();
  await chooseOption("Sending address", address);
  expect(screen.getByRole("button", { name: "About Microsoft 365 aliases" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Delegate inbox access" }));
  expect(api.update).toHaveBeenCalledWith({ rabbitId: "bot_test", organizationId: "org_support", baseRevision: 0,
    selection: { key: account.key, service: account.service, send: true, address } }, expect.anything());
});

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
  employeeInbox.mockRejectedValueOnce(Object.assign(new Error(), { status: 429 }));
  fireEvent.click(screen.getByText("Refresh"));
  expect(await screen.findByText(/showing previously loaded mail/i)).toBeTruthy();
  expect(screen.getByText("Friday instead.").closest("details")).toBe(detail);
  employeeInbox.mockRejectedValueOnce(Object.assign(new Error(), { status: 403 }));
  fireEvent.click(screen.getByText("Refresh"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByText("Friday instead.")).toBeNull();
});

