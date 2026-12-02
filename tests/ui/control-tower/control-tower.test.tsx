// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ControlTower } from "../../../packages/ui/src/control-tower/ControlTower";
import { createFixtureControlTowerClient } from "../../../packages/ui/src/control-tower/fixture-client";

afterEach(cleanup);

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };
  Element.prototype.scrollIntoView ??= function () {};
});

function memoryStorage() {
  const data = new Map<string, string>();
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
}

const column = (name: RegExp) => screen.getByRole("region", { name });
/** Radix tabs activate on mouse down. */
function openTab(name: string) {
  const tab = screen.getByRole("tab", { name });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
}

describe("ControlTower", () => {
  it("shows the runs board by stage, the metrics strip and the owner actions", async () => {
    render(<ControlTower client={createFixtureControlTowerClient()} />);
    await screen.findByRole("region", { name: /^Implement/ });
    for (const name of [/^Queued/, /^Implement/, /^Review/, /^Checks/, /^Ship gate/, /^Done/]) expect(column(name)).toBeTruthy();
    expect(within(column(/^Implement/)).getByRole("button", { name: /MOS-41/ })).toBeTruthy();
    expect(within(column(/^Ship gate/)).getByRole("button", { name: /MOS-37/ })).toBeTruthy();
    expect(within(column(/^Done/)).getByRole("button", { name: /MOS-30/ })).toBeTruthy();
    expect(screen.getByText(/Merged clean 100%/)).toBeTruthy();
    expect(screen.getByText(/\$4\.10\/merged PR \(metered\)/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "New task" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hire" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Factories" })).toBeTruthy();
  });

  it("hides owner-only actions from project members", async () => {
    render(<ControlTower client={createFixtureControlTowerClient({ role: "member" })} />);
    await screen.findByRole("region", { name: /^Implement/ });
    expect(screen.queryByRole("button", { name: "Hire" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Factories" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Roles" })).toBeNull();
    openTab("Employees");
    await screen.findByRole("heading", { name: "Ada" });
    expect(screen.queryByRole("button", { name: /Retire/ })).toBeNull();
    expect(screen.queryByRole("combobox", { name: /version/i })).toBeNull();
  });

  // Fault detected: members saw a direct-thread composer whose sends always failed (direct threads are owner-only).
  it("shows members the roster without the owner-only direct thread", async () => {
    const client = createFixtureControlTowerClient({ role: "member" });
    const listMessages = vi.spyOn(client, "listMessages");
    render(<ControlTower client={client} />);
    await screen.findByRole("region", { name: /^Implement/ });
    openTab("Employees");
    await screen.findByRole("heading", { name: "Ada" });
    expect(screen.queryByRole("textbox", { name: /Message Ada/ })).toBeNull();
    expect(listMessages.mock.calls.some(([target]) => target.employeeId !== undefined)).toBe(false);
  });

  // Fault detected: a Linear-only task was offered but the task route always refused it; the fields bypassed the shared Input.
  it("creates a task from a title only, with the shared Input", async () => {
    const client = createFixtureControlTowerClient();
    const createTask = vi.spyOn(client, "createTask");
    render(<ControlTower client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "New task" }));
    const dialog = await screen.findByRole("dialog", { name: "New factory task" });
    expect(within(dialog).queryByLabelText(/Linear issue/)).toBeNull();
    const title = within(dialog).getByLabelText("Title");
    expect(title.className).toContain("matrix-input");
    const create = within(dialog).getByRole("button", { name: "Create" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.change(title, { target: { value: "Add dark mode" } });
    fireEvent.click(create);
    await waitFor(() => expect(createTask).toHaveBeenCalledWith(expect.objectContaining({ title: "Add dark mode" })));
    expect(createTask.mock.calls[0]![0]).not.toHaveProperty("linearIdentifier");
  });

  it("opens Chat from the no-factory empty state", async () => {
    const onOpenChat = vi.fn();
    render(<ControlTower client={createFixtureControlTowerClient({ empty: true })} onOpenChat={onOpenChat} />);
    expect(await screen.findByText("Describe your factory in Chat")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Chat" }));
    expect(onOpenChat).toHaveBeenCalledWith(expect.stringContaining("factory"));
  });

  it("shows setup steps when the factory is unavailable, with fixed copy", async () => {
    render(<ControlTower client={createFixtureControlTowerClient({ unavailableCode: "factory_unavailable" })} />);
    expect(await screen.findByText("The software factory is not set up on this computer yet.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: /^Implement/ })).toBeNull();
  });

  it("opens a run page with its thread, cost basis and actions, and posts a message", async () => {
    const onOpenComputer = vi.fn();
    const onOpenCard = vi.fn();
    render(<ControlTower client={createFixtureControlTowerClient()} onOpenComputer={onOpenComputer} onOpenCard={onOpenCard} />);
    fireEvent.click(await screen.findByRole("button", { name: /MOS-41/ }));
    const page = await screen.findByRole("region", { name: /Run MOS-41/ });
    expect(await within(page).findByText("use the existing settings toggle component")).toBeTruthy();
    expect(within(page).getByText(/\$2\.40 api-equivalent/)).toBeTruthy();
    expect(within(page).getByText(/card chat · Slack · Linear/)).toBeTruthy();
    expect(within(page).getByText(/matrix-os v1/)).toBeTruthy();
    fireEvent.click(within(page).getByRole("button", { name: "Open computer" }));
    expect(onOpenComputer).toHaveBeenCalledWith(expect.objectContaining({ name: "Ada" }));
    fireEvent.click(within(page).getByRole("button", { name: "Open card" }));
    expect(onOpenCard).toHaveBeenCalledWith(expect.objectContaining({ taskId: "task_fixture41" }));

    const box = within(page).getByRole("textbox", { name: /Message Ada/ });
    fireEvent.change(box, { target: { value: "also update the docs" } });
    fireEvent.click(within(page).getByRole("button", { name: "Send" }));
    fireEvent.change(box, { target: { value: "next message typed while sending" } });
    expect(await within(page).findByText("also update the docs")).toBeTruthy();
    expect((box as HTMLTextAreaElement).value).toBe("next message typed while sending");
  });

  it("answers an open approval at the ship gate and runs slash commands", async () => {
    const client = createFixtureControlTowerClient();
    render(<ControlTower client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: /MOS-37/ }));
    const page = await screen.findByRole("region", { name: /Run MOS-37/ });
    const question = await within(page).findByRole("group", { name: "Ready to merge?" });
    fireEvent.click(within(question).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(within(page).queryByRole("group", { name: "Ready to merge?" })).toBeNull());

    const runCommand = vi.spyOn(client, "runCommand");
    fireEvent.click(within(page).getByRole("button", { name: "/pause" }));
    await waitFor(() => expect(runCommand).toHaveBeenCalledWith("run_fixture2", "pause"));
  });

  it("hires an employee through the Hire dialog", async () => {
    const client = createFixtureControlTowerClient();
    const hire = vi.spyOn(client, "hireEmployee");
    render(<ControlTower client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Hire" }));
    const dialog = await screen.findByRole("dialog", { name: "Hire an employee" });
    const name = within(dialog).getByLabelText("Name");
    expect(name.className).toContain("matrix-input");
    fireEvent.change(name, { target: { value: "Kai" } });
    fireEvent.keyDown(within(dialog).getByRole("combobox", { name: "Access source" }), { key: "Enter" });
    expect(within(dialog).getByRole("option", { name: /Matrix AI credits/ }).getAttribute("aria-disabled")).toBe("true"); // the platform refuses matrix_ai hires (ENG-622)
    fireEvent.keyDown(within(dialog).getByRole("option", { name: /Own Claude/ }), { key: "Enter" }); // a modal <dialog> makes menus outside it inert
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Engineer/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Hire" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Hire an employee" })).toBeNull());
    expect(hire).toHaveBeenCalledWith(expect.objectContaining({ name: "Kai", accessSource: "own_login" }));
    openTab("Employees");
    expect(await screen.findByRole("button", { name: /^Kai/ })).toBeTruthy();
  });

  it("shows the Hire empty state when there are no employees", async () => {
    render(<ControlTower client={createFixtureControlTowerClient({ noEmployees: true })} />);
    await screen.findByRole("tab", { name: "Employees" });
    openTab("Employees");
    expect(await screen.findByText("Hire your first employee")).toBeTruthy();
  });

  it("lists role versions, diffs and restores them, and edits in Chat", async () => {
    const onOpenChat = vi.fn();
    render(<ControlTower client={createFixtureControlTowerClient()} onOpenChat={onOpenChat} />);
    await screen.findByRole("tab", { name: "Roles" });
    openTab("Roles");
    fireEvent.click(await screen.findByRole("button", { name: /Reviewer/ }));
    const detail = await screen.findByRole("region", { name: /Role reviewer/ });
    expect(await within(detail).findByText("Insist on tests")).toBeTruthy();
    fireEvent.click(within(detail).getByRole("button", { name: "Diff v1 → v2" }));
    expect(await within(detail).findByText(/\+\+\+ v2/)).toBeTruthy();
    fireEvent.click(within(detail).getByRole("button", { name: "Restore v1" }));
    expect(await within(detail).findByText("v3")).toBeTruthy();
    fireEvent.click(within(detail).getByRole("button", { name: "Edit in Chat" }));
    expect(onOpenChat).toHaveBeenCalledWith(expect.stringContaining("reviewer"));
  });

  it("shows fixed copy, never server text, when an action fails", async () => {
    const client = createFixtureControlTowerClient();
    render(<ControlTower client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: /MOS-41/ }));
    const page = await screen.findByRole("region", { name: /Run MOS-41/ });
    await within(page).findByText("use the existing settings toggle component");
    client.setFailure("generic");
    await act(async () => { fireEvent.click(within(page).getByRole("button", { name: "/stop" })); });
    expect(await screen.findByText("Something went wrong in the factory.")).toBeTruthy();
  });

  it("keeps the selected tab and run across remounts", async () => {
    const storage = memoryStorage();
    const client = createFixtureControlTowerClient();
    const first = render(<ControlTower client={client} storage={storage} selectionKey="ct" />);
    fireEvent.click(await screen.findByRole("button", { name: /MOS-41/ }));
    await screen.findByRole("region", { name: /Run MOS-41/ });
    first.unmount();
    render(<ControlTower client={client} storage={storage} selectionKey="ct" />);
    expect(await screen.findByRole("region", { name: /Run MOS-41/ })).toBeTruthy();
  });

  // Fault detected: a local test computer had no way to give its employees GitHub access, or members saw the token form.
  it("asks the owner for a development GitHub token in local test mode and hides it once saved", async () => {
    const token = `github_pat_${"A".repeat(22)}_${"b".repeat(59)}`;
    const client = createFixtureControlTowerClient({ localMode: true, devGithubToken: false });
    const save = vi.spyOn(client, "saveDevGithubToken");
    render(<ControlTower client={client} />);
    const notice = await screen.findByRole("region", { name: "GitHub token for local employees" });
    const input = within(notice).getByLabelText("Fine-grained token") as HTMLInputElement;
    expect(input.type).toBe("password");
    fireEvent.change(input, { target: { value: "ghp_short" } });
    fireEvent.click(within(notice).getByRole("button", { name: "Save token" }));
    expect(await within(notice).findByText(/does not look like a GitHub token/)).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: token } });
    fireEvent.click(within(notice).getByRole("button", { name: "Save token" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "GitHub token for local employees" })).toBeNull());
    expect(save).toHaveBeenCalledWith(token);
  });

  // Fault detected: with two factories, New task always targeted the first and the board mixed both factories' runs.
  it("scopes the board and New task to the factory picked in the header", async () => {
    const client = createFixtureControlTowerClient();
    const listFiles = client.listFiles;
    vi.spyOn(client, "listFiles").mockImplementation(async (kind) => {
      const files = await listFiles(kind);
      return kind === "factory" ? [...files, { ...files[0]!, id: "docs-site", name: "Docs site" }] : files;
    });
    const listRuns = vi.spyOn(client, "listRuns");
    const createTask = vi.spyOn(client, "createTask");
    render(<ControlTower client={client} />);
    const picker = await screen.findByRole("combobox", { name: "Factory" });
    expect(screen.queryByRole("button", { name: "New task" })).toBeNull();
    fireEvent.keyDown(picker, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Docs site" }));
    await waitFor(() => expect(listRuns).toHaveBeenCalledWith(expect.objectContaining({ factoryId: "docs-site" })));
    fireEvent.click(await screen.findByRole("button", { name: "New task" }));
    const dialog = await screen.findByRole("dialog", { name: "New factory task" });
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Fix the docs nav" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(createTask).toHaveBeenCalledWith(expect.objectContaining({ factoryId: "docs-site" })));
  });

  // Fault detected: clicking /status showed nothing; the command's reply was dropped.
  it("shows the /status reply on the run page", async () => {
    render(<ControlTower client={createFixtureControlTowerClient()} />);
    fireEvent.click(await screen.findByRole("button", { name: /MOS-41/ }));
    const page = await screen.findByRole("region", { name: /Run MOS-41/ });
    await within(page).findByText("use the existing settings toggle component");
    fireEvent.click(within(page).getByRole("button", { name: "/status" }));
    expect(await within(page).findByText("Run is running.")).toBeTruthy();
  });

  // Fault detected: the box counted characters, so 3,000 three-byte characters passed but the server refused them.
  it("refuses a message over the 8 KiB byte limit before sending", async () => {
    render(<ControlTower client={createFixtureControlTowerClient()} />);
    fireEvent.click(await screen.findByRole("button", { name: /MOS-41/ }));
    const page = await screen.findByRole("region", { name: /Run MOS-41/ });
    fireEvent.change(within(page).getByRole("textbox", { name: /Message Ada/ }), { target: { value: "\u4e2d".repeat(3000) } });
    expect((within(page).getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(page).getByText("That message is too large.")).toBeTruthy();
  });

  // Fault detected: a file whose only version was v1 offered no Restore after a bad edit on disk.
  it("offers Restore of the current version when the file on disk is invalid", async () => {
    const client = createFixtureControlTowerClient();
    const listFiles = client.listFiles;
    vi.spyOn(client, "listFiles").mockImplementation(async (kind) => (await listFiles(kind)).map((file) => file.id === "engineer"
      ? { ...file, valid: false, issues: [{ code: "invalid_yaml", path: [], message: "Bad YAML" }] } : file));
    const restore = vi.spyOn(client, "restore");
    render(<ControlTower client={client} />);
    await screen.findByRole("tab", { name: "Roles" });
    openTab("Roles");
    fireEvent.click(await screen.findByRole("button", { name: /Engineer/ }));
    const detail = await screen.findByRole("region", { name: /Role engineer/ });
    fireEvent.click(await within(detail).findByRole("button", { name: "Restore v1" }));
    await waitFor(() => expect(restore).toHaveBeenCalledWith("role", "engineer", 1, 1));
  });

  // Fault detected: a restore replaced a version saved after the owner opened the history.
  it("refuses a restore over a newer save and shows the reload copy", async () => {
    const client = createFixtureControlTowerClient();
    const listFiles = client.listFiles;
    vi.spyOn(client, "listFiles").mockImplementation(async (kind) => (await listFiles(kind)).map((file) => file.id === "reviewer" ? { ...file, version: 1 } : file));
    render(<ControlTower client={client} />);
    await screen.findByRole("tab", { name: "Roles" });
    openTab("Roles");
    fireEvent.click(await screen.findByRole("button", { name: /Reviewer/ }));
    const detail = await screen.findByRole("region", { name: /Role reviewer/ });
    fireEvent.click(await within(detail).findByRole("button", { name: "Restore v2" }));
    expect(await screen.findByText("This changed since you loaded it. Reload and try again.")).toBeTruthy();
    expect(within(detail).queryByText("v3")).toBeNull();
  });

  // Fault detected: after a refused restore the history reloaded, but a retry still sent the
  // stale base version from the overview, so every retry failed until the overview refreshed.
  it("retries a refused restore from the newest version the reloaded history shows", async () => {
    const client = createFixtureControlTowerClient();
    const listFiles = client.listFiles;
    vi.spyOn(client, "listFiles").mockImplementation(async (kind) => (await listFiles(kind)).map((file) => file.id === "reviewer" ? { ...file, version: 1 } : file));
    const restore = vi.spyOn(client, "restore");
    render(<ControlTower client={client} />);
    await screen.findByRole("tab", { name: "Roles" });
    openTab("Roles");
    fireEvent.click(await screen.findByRole("button", { name: /Reviewer/ }));
    const detail = await screen.findByRole("region", { name: /Role reviewer/ });
    fireEvent.click(await within(detail).findByRole("button", { name: "Restore v2" }));
    await screen.findByText("This changed since you loaded it. Reload and try again.");
    await waitFor(() => expect(within(detail).queryByRole("button", { name: "Restore v2" })).toBeNull());
    fireEvent.click(within(detail).getByRole("button", { name: "Restore v1" }));
    await waitFor(() => expect(restore).toHaveBeenLastCalledWith("role", "reviewer", 1, 2));
    expect(await within(detail).findByText("v3")).toBeTruthy();
  });

  it("shows no token notice to members or outside local test mode", async () => {
    render(<ControlTower client={createFixtureControlTowerClient({ role: "member", localMode: true, devGithubToken: false })} />);
    await screen.findByRole("region", { name: /^Implement/ });
    expect(screen.queryByRole("region", { name: "GitHub token for local employees" })).toBeNull();
    cleanup();
    render(<ControlTower client={createFixtureControlTowerClient({ devGithubToken: false })} />);
    await screen.findByRole("region", { name: /^Implement/ });
    expect(screen.queryByRole("region", { name: "GitHub token for local employees" })).toBeNull();
  });
});
