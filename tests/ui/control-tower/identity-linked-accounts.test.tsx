// @vitest-environment jsdom
/**
 * Employee identity and linked accounts in Control Tower (spec 2730
 * "Employees", "Who can do what"): the owner edits identity, members read it;
 * avatar files are prechecked before upload; the signature preview matches the
 * shared contract helper; linked accounts gate fixes by `canEdit`; the HTTP
 * client sends the coordinator's shapes and validates every response.
 */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ControlTower } from "../../../packages/ui/src/control-tower/ControlTower";
import { EmployeeAvatar } from "../../../packages/ui/src/control-tower/primitives";
import { NameStep } from "../../../packages/ui/src/control-tower/hire/HireSteps";
import { ControlTowerRequestError } from "../../../packages/ui/src/control-tower/client";
import { createFixtureControlTowerClient } from "../../../packages/ui/src/control-tower/fixture-client";
import { fixtureEmployee, fixtureLinkedAccounts } from "../../../packages/ui/src/control-tower/fixture-data";
import { createHttpControlTowerClient } from "../../../packages/ui/src/control-tower/http-client";
import {
  avatarFileProblem, identityDraft, identityPatch, signaturePreview, steerChannels, steerSummary,
} from "../../../packages/ui/src/control-tower/identity-model";

afterEach(cleanup);

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };
  Element.prototype.scrollIntoView ??= function () {};
});

function openTab(name: string) {
  const tab = screen.getByRole("tab", { name });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
}

async function openProfile(name: string) {
  await screen.findByRole("tab", { name: /Employees/ });
  openTab("Employees");
  const roster = await screen.findByRole("list", { name: "Employees" });
  fireEvent.click(within(roster).getByRole("button", { name: new RegExp(`^${name}`) }));
  return screen.findByRole("region", { name: `Employee ${name}` });
}

describe("identity model", () => {
  // Fault detected: an oversize or non-image file reached the upload request.
  it("prechecks avatar files by type and the 512 KiB limit", () => {
    expect(avatarFileProblem({ type: "image/png", size: 1024 })).toBeNull();
    expect(avatarFileProblem({ type: "image/webp", size: 512 * 1024 })).toBeNull();
    expect(avatarFileProblem({ type: "image/jpeg", size: 512 * 1024 + 1 })).toBe("size");
    expect(avatarFileProblem({ type: "image/gif", size: 10 })).toBe("type");
    expect(avatarFileProblem({ type: "image/svg+xml", size: 10 })).toBe("type");
    expect(avatarFileProblem({ type: "image/png", size: 0 })).toBe("empty");
  });

  // Fault detected: unchanged fields were sent (overwriting a concurrent edit) or an empty title did not clear it.
  it("sends only changed fields and clears an emptied title", () => {
    const employee = fixtureEmployee({ title: "Engineer", bio: "Builds things" });
    expect(identityPatch(employee, identityDraft(employee))).toBeNull();
    expect(identityPatch(employee, { ...identityDraft(employee), title: "  " })).toEqual({ title: null });
    expect(identityPatch(employee, { ...identityDraft(employee), name: " Ada L ", signatureStyle: "name" })).toEqual({ name: "Ada L", signatureStyle: "name" });
    expect(identityPatch(employee, { ...identityDraft(employee), name: " " })).toBeNull();
  });

  it("previews the Linear signature with the shared helper", () => {
    const roles = [{ roleId: "engineer", roleVersion: 1 }];
    expect(signaturePreview({ name: "Ada", title: "", bio: "", signatureStyle: "name_role" }, roles).linearSignature).toBe("Ada · Engineer");
    expect(signaturePreview({ name: "Ada", title: "Staff engineer", bio: "", signatureStyle: "name_title" }, roles).linearReply).toMatch(/\n\n— Ada · Staff engineer$/);
    expect(signaturePreview({ name: "Ada", title: "Staff", bio: "", signatureStyle: "name" }, roles).linearSignature).toBe("Ada");
  });

  it("derives where a person can steer from their link statuses", () => {
    const [owner, nima, sara] = fixtureLinkedAccounts().people;
    expect(steerChannels(owner!)).toEqual(["slack", "linear", "github"]);
    expect(steerChannels(nima!)).toEqual([]);
    expect(steerChannels(sara!)).toEqual(["slack", "linear"]);
    expect(steerSummary(nima!)).toBe("Steers from Control Tower and Chat");
  });
});

describe("Identity section", () => {
  // Fault detected: an identity save ignored the employee's revision, so a stale edit overwrote a newer one.
  it("lets the owner edit identity with the employee's revision and shows it in the roster", async () => {
    const client = createFixtureControlTowerClient();
    const update = vi.spyOn(client, "updateEmployeeIdentity");
    render(<ControlTower client={client} />);
    const profile = await openProfile("Ada");
    fireEvent.click(within(profile).getByRole("button", { name: "Edit identity" }));
    fireEvent.change(within(profile).getByLabelText("Title"), { target: { value: "Staff engineer" } });
    fireEvent.change(within(profile).getByLabelText("Bio"), { target: { value: "Ships small PRs." } });
    expect(within(profile).getByTestId("linear-signature").textContent).toBe("— Ada · Engineer");
    fireEvent.click(within(profile).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("emp_fixtureada", 1, { title: "Staff engineer", bio: "Ships small PRs." }));
    expect(await within(profile).findByText("Ships small PRs.")).toBeTruthy();
    const roster = screen.getByRole("list", { name: "Employees" });
    expect(await within(roster).findByText("Staff engineer")).toBeTruthy();
  });

  it("shows fixed conflict copy when the employee changed since it was loaded", async () => {
    const client = createFixtureControlTowerClient();
    vi.spyOn(client, "updateEmployeeIdentity").mockRejectedValueOnce(new ControlTowerRequestError("revision_conflict", 409));
    render(<ControlTower client={client} />);
    const profile = await openProfile("Ada");
    fireEvent.click(within(profile).getByRole("button", { name: "Edit identity" }));
    fireEvent.change(within(profile).getByLabelText("Title"), { target: { value: "Lead" } });
    fireEvent.click(within(profile).getByRole("button", { name: "Save" }));
    expect((await within(profile).findByRole("alert")).textContent).toBe("This changed since you loaded it. Reload and try again.");
  });

  // Fault detected: a save during another session's edit sent the stale title with the newer revision and silently undid it.
  it("saves against the revision editing began from, so another session's change is not undone", async () => {
    const client = createFixtureControlTowerClient();
    const update = vi.spyOn(client, "updateEmployeeIdentity");
    render(<ControlTower client={client} />);
    const profile = await openProfile("Ada");
    fireEvent.click(within(profile).getByRole("button", { name: "Edit identity" }));
    await client.updateEmployeeIdentity("emp_fixtureada", 1, { title: "Lead" });
    expect(await within(screen.getByRole("list", { name: "Employees" })).findByText("Lead")).toBeTruthy();
    fireEvent.change(within(profile).getByLabelText("Bio"), { target: { value: "Ships small PRs." } });
    fireEvent.click(within(profile).getByRole("button", { name: "Save" }));
    expect((await within(profile).findByRole("alert")).textContent).toBe("This changed since you loaded it. Reload and try again.");
    expect(update).toHaveBeenLastCalledWith("emp_fixtureada", 1, { bio: "Ships small PRs." });
    expect((await client.listEmployees()).find((candidate) => candidate.id === "emp_fixtureada")?.title).toBe("Lead");
  });

  // Fault detected: a project member could edit an employee's identity or photo.
  it("shows identity read-only to project members", async () => {
    render(<ControlTower client={createFixtureControlTowerClient({ role: "member" })} />);
    const profile = await openProfile("Ada");
    expect(within(profile).getByText("Identity")).toBeTruthy();
    expect(within(profile).getByTestId("linear-signature").textContent).toBe("— Ada · Engineer");
    expect(within(profile).queryByRole("button", { name: "Edit identity" })).toBeNull();
    expect(within(profile).queryByRole("button", { name: /photo/i })).toBeNull();
    expect(within(profile).queryByLabelText("Choose a photo")).toBeNull();
  });

  // Fault detected: a wrong-type or oversize image was uploaded (and refused late) instead of being stopped in the client.
  it("refuses a wrong type or oversize photo before uploading", async () => {
    const client = createFixtureControlTowerClient();
    const upload = vi.spyOn(client, "uploadEmployeeAvatar");
    render(<ControlTower client={client} />);
    const profile = await openProfile("Ada");
    const input = within(profile).getByLabelText("Choose a photo") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["GIF89a"], "a.gif", { type: "image/gif" })] } });
    expect((await within(profile).findByRole("alert")).textContent).toBe("Use a PNG, JPEG or WebP image.");
    fireEvent.change(input, { target: { files: [new File([new Uint8Array(512 * 1024 + 1)], "big.png", { type: "image/png" })] } });
    expect((await within(profile).findByRole("alert")).textContent).toBe("Use an image of at most 512 KB.");
    expect(upload).not.toHaveBeenCalled();
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])], "ada.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [png] } });
    await waitFor(() => expect(upload).toHaveBeenCalledWith("emp_fixtureada", png));
    expect(await within(profile).findByRole("button", { name: /Remove/ })).toBeTruthy();
  });
});

describe("Employee avatar", () => {
  // Fault detected: an uploaded photo the browser cannot decode left a broken image instead of the generated face.
  it("falls back to the generated face when the photo cannot be shown, and retries a new photo", () => {
    const { container, rerender } = render(<EmployeeAvatar name="Ada Lovelace" src="data:image/png;base64,AAAA" />);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("AL")).toBeTruthy();
    rerender(<EmployeeAvatar name="Ada Lovelace" src="data:image/png;base64,BBBB" />);
    expect(container.querySelector("img")).not.toBeNull();
  });
});

describe("fixture avatars", () => {
  // Fault detected: replaced or removed photos stayed in the fixture's memory.
  it("drops a photo once it is replaced or removed", async () => {
    const client = createFixtureControlTowerClient();
    const png = (tail: number) => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, tail])], { type: "image/png" });
    const first = png(1);
    const firstEtag = (await client.uploadEmployeeAvatar("emp_fixtureada", first)).avatar;
    if (firstEtag.kind !== "uploaded") throw new Error("expected an uploaded avatar");
    expect(await client.loadEmployeeAvatar("emp_fixtureada", firstEtag.etag)).toBe(first);
    const second = png(2);
    const secondEtag = (await client.uploadEmployeeAvatar("emp_fixtureada", second)).avatar;
    if (secondEtag.kind !== "uploaded") throw new Error("expected an uploaded avatar");
    expect(await client.loadEmployeeAvatar("emp_fixtureada", firstEtag.etag)).not.toBe(first);
    expect(await client.loadEmployeeAvatar("emp_fixtureada", secondEtag.etag)).toBe(second);
    await client.removeEmployeeAvatar("emp_fixtureada");
    expect(await client.loadEmployeeAvatar("emp_fixtureada", secondEtag.etag)).not.toBe(second);
  });
});

describe("Linked accounts panel", () => {
  async function openPanel() {
    fireEvent.click(await screen.findByRole("button", { name: "Linked accounts" }));
    return screen.findByRole("list", { name: "People" });
  }

  it("shows each person's Slack, Linear and GitHub status and lets the owner fix anyone", async () => {
    const client = createFixtureControlTowerClient();
    const linear = vi.spyOn(client, "setLinearLink");
    const github = vi.spyOn(client, "setGithubLink");
    render(<ControlTower client={client} />);
    const people = await openPanel();
    const nima = within(people).getByRole("article", { name: "Nima" });
    expect(within(nima).getAllByText("Not linked")).toHaveLength(2);
    expect(within(nima).getByText("No match")).toBeTruthy();
    expect(within(nima).getByText(/Ask Nima to link Slack/)).toBeTruthy();
    fireEvent.change(within(nima).getByLabelText("Linear email for Nima"), { target: { value: "nima@example.com" } });
    fireEvent.click(within(nima).getByRole("button", { name: "Link Nima's Linear user" }));
    await waitFor(() => expect(linear).toHaveBeenCalledWith("user_nima", "nima@example.com"));
    expect(await within(nima).findByText("Linked by owner")).toBeTruthy();
    fireEvent.change(within(nima).getByLabelText("GitHub username for Nima"), { target: { value: "nima-n" } });
    fireEvent.click(within(nima).getByRole("button", { name: "Link Nima's GitHub" }));
    await waitFor(() => expect(github).toHaveBeenCalledWith("user_nima", "nima-n"));
    expect(await within(nima).findByText("Can write")).toBeTruthy();
    const sara = within(people).getByRole("article", { name: "Sara" });
    expect(within(sara).getByText("No write access")).toBeTruthy();
    expect(within(sara).getByText(/sara-k cannot write to HamedMP\/matrix-os/)).toBeTruthy();
  });

  // Fault detected: after linking Slack in another window, the panel kept showing "Not linked" until it was reopened.
  it("reloads link statuses when the user comes back to the window", async () => {
    const client = createFixtureControlTowerClient();
    render(<ControlTower client={client} />);
    const people = await openPanel();
    expect(within(within(people).getByRole("article", { name: "Nima" })).getAllByText("Not linked")).toHaveLength(2);
    const current = await client.getLinkedAccounts();
    vi.spyOn(client, "getLinkedAccounts").mockResolvedValue({
      ...current,
      people: current.people.map((person) => person.userId === "user_nima" ? { ...person, slack: { ...person.slack, status: "linked" } } : person),
    });
    fireEvent.focus(window);
    await waitFor(() => expect(within(within(people).getByRole("article", { name: "Nima" })).getAllByText("Not linked")).toHaveLength(1));
    expect(within(within(people).getByRole("article", { name: "Nima" })).getByText("Steers from Control Tower, Chat and Slack")).toBeTruthy();
  });

  // Fault detected: a status read that started before a save finished afterwards and showed the old link again.
  it("keeps a saved link when an older status read finishes after the save", async () => {
    const client = createFixtureControlTowerClient();
    render(<ControlTower client={client} />);
    const people = await openPanel();
    const stale = await client.getLinkedAccounts();
    let finish: (value: typeof stale) => void = () => {};
    vi.spyOn(client, "getLinkedAccounts").mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    fireEvent.focus(window);
    await waitFor(() => expect(client.getLinkedAccounts).toHaveBeenCalled());
    const nima = within(people).getByRole("article", { name: "Nima" });
    fireEvent.change(within(nima).getByLabelText("GitHub username for Nima"), { target: { value: "nima-n" } });
    fireEvent.click(within(nima).getByRole("button", { name: "Link Nima's GitHub" }));
    expect(await within(nima).findByText("Can write")).toBeTruthy();
    finish(stale);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(within(within(people).getByRole("article", { name: "Nima" })).getByText("Can write")).toBeTruthy();
  });

  // Fault detected: a member could change another person's links or pick Linear users.
  it("lets a member fix only their own links", async () => {
    render(<ControlTower client={createFixtureControlTowerClient({ role: "member" })} />);
    const people = await openPanel();
    const self = within(people).getByRole("article", { name: "Nima" });
    expect(within(self).getByText("You")).toBeTruthy();
    expect(within(self).getByLabelText("GitHub username for Nima")).toBeTruthy();
    expect(within(self).queryByLabelText("Linear email for Nima")).toBeNull();
    expect(within(self).getByText(/send the Matrix app a direct message/)).toBeTruthy();
    const sara = within(people).getByRole("article", { name: "Sara" });
    expect(within(sara).queryByRole("button", { name: "Change" })).toBeNull();
    expect(within(sara).queryByRole("button", { name: "Remove" })).toBeNull();
    expect(within(sara).queryByRole("button", { name: "Remove Linear link" })).toBeNull();
  });

  it("shows fixed copy when a GitHub login is already linked to someone else", async () => {
    render(<ControlTower client={createFixtureControlTowerClient()} />);
    const people = await openPanel();
    const nima = within(people).getByRole("article", { name: "Nima" });
    fireEvent.change(within(nima).getByLabelText("GitHub username for Nima"), { target: { value: "HamedMP" } });
    fireEvent.click(within(nima).getByRole("button", { name: "Link Nima's GitHub" }));
    expect((await within(nima).findByRole("alert")).textContent).toBe("That account is already linked to another person.");
  });
});

describe("shared text fields", () => {
  // Fault detected: new text fields were native inputs, so shared Input style and error fixes never reached them.
  it("renders identity, link and hire title fields with the shared Input", async () => {
    render(<ControlTower client={createFixtureControlTowerClient()} />);
    const profile = await openProfile("Ada");
    fireEvent.click(within(profile).getByRole("button", { name: "Edit identity" }));
    expect(within(profile).getByLabelText("Name").classList.contains("matrix-input")).toBe(true);
    expect(within(profile).getByLabelText("Title").classList.contains("matrix-input")).toBe(true);
    cleanup();
    render(<ControlTower client={createFixtureControlTowerClient()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Linked accounts" }));
    expect((await screen.findByLabelText("GitHub username for Nima")).classList.contains("matrix-input")).toBe(true);
    cleanup();
    render(<NameStep name="" title="" suggestions={[]} onName={() => {}} onTitle={() => {}} />);
    expect(screen.getByLabelText("Title (optional)").classList.contains("matrix-input")).toBe(true);
  });
});

describe("http client: identity and linked accounts", () => {
  const GATEWAY = "https://app.matrix-os.com/vm/hamed";
  function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }
  function recorder(responses: Response[]) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      const next = responses.shift();
      if (!next) throw new Error("no response queued");
      return next;
    }) as unknown as typeof globalThis.fetch;
    return { calls, client: createHttpControlTowerClient({ gatewayUrl: GATEWAY, fetch }) };
  }
  const employee = fixtureEmployee({ id: "emp_fixtureada", revision: 3 });

  it("patches identity with the base revision and validates the employee", async () => {
    const { calls, client } = recorder([json({ employee: { ...employee, title: "Lead", revision: 4 } })]);
    await expect(client.updateEmployeeIdentity("emp_fixtureada", 3, { title: "Lead" })).resolves.toMatchObject({ title: "Lead", revision: 4 });
    expect(calls[0]!.url).toBe(`${GATEWAY}/api/factory/employees/emp_fixtureada/identity`);
    expect(calls[0]!.init.method).toBe("PATCH");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ baseRevision: 3, title: "Lead" });
  });

  // Fault detected: the photo was wrapped in JSON or multipart, or an oversize file was sent at all.
  it("uploads the avatar as the raw body with its type and refuses oversize files locally", async () => {
    const { calls, client } = recorder([json({ employee: { ...employee, avatar: { kind: "uploaded", etag: "a".repeat(32), slackReady: false } } })]);
    const image = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
    await expect(client.uploadEmployeeAvatar("emp_fixtureada", image)).resolves.toMatchObject({ avatar: { kind: "uploaded" } });
    expect(calls[0]!.init.method).toBe("PUT");
    expect(calls[0]!.init.body).toBe(image);
    expect((calls[0]!.init.headers as Record<string, string>)["content-type"]).toBe("image/png");
    await expect(client.uploadEmployeeAvatar("emp_fixtureada", new Blob([new Uint8Array(512 * 1024 + 1)], { type: "image/png" })))
      .rejects.toMatchObject({ code: "payload_too_large" });
    expect(calls).toHaveLength(1);
  });

  it("loads an avatar only as an allowed image type", async () => {
    const etag = "b".repeat(32);
    const { calls, client } = recorder([
      new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/webp" } }),
      new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }),
    ]);
    const blob = await client.loadEmployeeAvatar("emp_fixtureada", etag);
    expect(blob.size).toBe(3);
    expect(calls[0]!.url).toBe(`${GATEWAY}/api/factory/employees/emp_fixtureada/avatar?v=${etag}`);
    await expect(client.loadEmployeeAvatar("emp_fixtureada", etag)).rejects.toBeInstanceOf(ControlTowerRequestError);
    await expect(client.loadEmployeeAvatar("emp_fixtureada", "../x")).rejects.toMatchObject({ code: "not_found" });
  });

  // Fault detected: a malformed linked accounts payload (an email leaking in) reached the panel.
  it("validates linked accounts and link responses against the contract", async () => {
    const good = fixtureLinkedAccounts();
    const leaky = { ...good, people: [{ ...good.people[0], email: "hamed@example.com" }] };
    const { calls, client } = recorder([json(good), json(leaky), json({ person: good.people[1] }), json({ error: { code: "link_not_found" } }, 404)]);
    await expect(client.getLinkedAccounts()).resolves.toEqual(good);
    await expect(client.getLinkedAccounts()).rejects.toBeInstanceOf(ControlTowerRequestError);
    await expect(client.setGithubLink("user_nima", "nima-n")).resolves.toMatchObject({ userId: "user_nima" });
    expect(calls[2]!.url).toBe(`${GATEWAY}/api/factory/linked-accounts/user_nima/github`);
    expect(JSON.parse(String(calls[2]!.init.body))).toEqual({ login: "nima-n" });
    await expect(client.setLinearLink("user_nima", "x@example.com")).rejects.toMatchObject({ code: "link_not_found" });
    await expect(client.setGithubLink("../owner", null)).rejects.toMatchObject({ code: "not_found" });
  });
});
