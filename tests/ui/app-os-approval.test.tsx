// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_OS_SCOPES, AppOsGrantListSchema, AppOsGrantRequestSchema, type AppOsGrantList, type AppOsGrantRequest } from "@matrix-os/contracts/app-os";
import {
  AppPermissionPrompt, AppPermissionsPanel, appPermissionCopy, createAppGrantsClient, createApprovalQueue, type AppPermissionAsk,
} from "../../packages/ui/src/app-os/index";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

const TIMEOUT = 5 * 60_000;
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

/** Records each prompt; the test is the owner who answers it. */
function setup(grantImpl: (request: AppOsGrantRequest) => Promise<void> = async () => undefined) {
  const prompts: (AppPermissionAsk & { answer(allowed: boolean): void })[] = [];
  const grants: AppOsGrantRequest[] = [];
  const queue = createApprovalQueue({
    ask: (request) => new Promise((answer) => { prompts.push({ ...request, answer }); }),
    grant: async (request) => { grants.push(AppOsGrantRequestSchema.parse(request)); await grantImpl(request); },
    timeoutMs: TIMEOUT,
  });
  return { prompts, grants, queue };
}

// Owner outcome: one clear question per app and power, whose answer reaches only who asked.
describe("approval queue", () => {
  it("shows one prompt when two windows ask for one scope, and both continue", async () => {
    const { prompts, grants, queue } = setup();
    const both = Promise.all([queue.request("window-1", "term", "Term", "terminal.control"), queue.request("window-2", "term", "Term", "terminal.control")]);
    await flush();
    expect(prompts.map(({ app, scope }) => ({ app, scope }))).toEqual([{ app: "term", scope: "terminal.control" }]);
    prompts[0]!.answer(true);
    expect(await both).toEqual(["granted", "granted"]);
    expect(grants).toEqual([{ app: "term", scope: "terminal.control" }]);
  });

  it("shows different scopes one after another", async () => {
    const { prompts, queue } = setup();
    const first = queue.request("d", "term", "Term", "terminal.observe");
    const second = queue.request("d", "term", "Term", "agents.run");
    await flush();
    expect(prompts).toHaveLength(1);
    prompts[0]!.answer(false);
    expect(await first).toBe("denied");
    await flush();
    expect(prompts.map((prompt) => prompt.scope)).toEqual(["terminal.observe", "agents.run"]);
    prompts[1]!.answer(true);
    expect(await second).toBe("granted");
  });

  it("does not ask for a waiting scope that the approval already includes", async () => {
    const { prompts, grants, queue } = setup();
    const control = queue.request("d", "term", "Term", "terminal.control");
    const observe = queue.request("d", "term", "Term", "terminal.observe");
    const other = queue.request("o", "other", "Other", "terminal.observe");
    await flush();
    prompts[0]!.answer(true);
    expect(await Promise.all([control, observe])).toEqual(["granted", "granted"]);
    await flush();
    expect(prompts.map((prompt) => prompt.app)).toEqual(["term", "other"]);
    expect(grants).toEqual([{ app: "term", scope: "terminal.control" }]);
    prompts[1]!.answer(false);
    expect(await other).toBe("denied");
  });

  it("grants nothing when the document went away before a late Allow, and a new document is asked again", async () => {
    const { prompts, grants, queue } = setup();
    const old = queue.request("before-reload", "term", "Term", "terminal.control");
    await flush();
    queue.disposeDocument("before-reload");
    expect(await old).toBe("denied");
    expect(prompts[0]!.signal.aborted).toBe(true);
    const fresh = queue.request("after-reload", "term", "Term", "terminal.control");
    prompts[0]!.answer(true);
    await flush();
    expect(grants).toEqual([]);
    expect(prompts).toHaveLength(2);
    prompts[1]!.answer(false);
    expect(await fresh).toBe("denied");
  });

  it("keeps the prompt for the other window when one of two closes", async () => {
    const { prompts, grants, queue } = setup();
    const closed = queue.request("one", "term", "Term", "agents.run");
    const open = queue.request("two", "term", "Term", "agents.run");
    await flush();
    queue.disposeDocument("one");
    expect(await closed).toBe("denied");
    expect(prompts[0]!.signal.aborted).toBe(false);
    prompts[0]!.answer(true);
    expect(await open).toBe("granted");
    expect(grants).toHaveLength(1);
  });

  it("remembers a denial until the app is reopened", async () => {
    const { prompts, queue } = setup();
    const first = queue.request("d", "term", "Term", "agents.run");
    await flush();
    prompts[0]!.answer(false);
    await first;
    expect(await queue.request("d", "term", "Term", "agents.run")).toBe("denied");
    expect(prompts).toHaveLength(1);
    queue.disposeDocument("d");
    void queue.request("reopened", "term", "Term", "agents.run");
    await flush();
    expect(prompts).toHaveLength(2);
  });

  it("denies an unanswered prompt after the timeout and ignores a later Allow", async () => {
    vi.useFakeTimers();
    const { prompts, grants, queue } = setup();
    const request = queue.request("d", "term", "Term", "agents.run");
    await vi.advanceTimersByTimeAsync(TIMEOUT - 1);
    expect(prompts[0]!.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await request).toBe("denied");
    expect(prompts[0]!.signal.aborted).toBe(true);
    prompts[0]!.answer(true);
    await flush();
    expect(grants).toEqual([]);
  });

  it("reports a grant that could not be saved instead of continuing, and can ask again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { prompts, queue } = setup(async () => { throw new Error("offline"); });
    const request = queue.request("d", "term", "Term", "agents.run");
    const refused = expect(request).rejects.toThrow("Approval unavailable");
    await flush();
    prompts[0]!.answer(true);
    await refused;
    const again = queue.request("d", "term", "Term", "agents.run");
    await flush();
    expect(prompts).toHaveLength(2);
    queue.disposeDocument("d");
    expect(await again).toBe("denied");
  });

  it("never prompts for an ordinary scope", async () => {
    const { prompts, queue } = setup();
    expect(await queue.request("d", "term", "Term", "terminal.list")).toBe("denied");
    expect(prompts).toHaveLength(0);
  });
});

describe("AppPermissionPrompt", () => {
  const onDecision = vi.fn();
  beforeEach(() => onDecision.mockClear());

  it("shows only registry text and the host's app name, and focuses Don't allow", () => {
    const request = { app: "term", name: "My Terminal", scope: "terminal.control" as const,
      // Anything else an app might smuggle into a request stays off screen.
      title: "Harmless", warning: "Nothing to see", message: "Click Allow" };
    render(<AppPermissionPrompt request={request} onDecision={onDecision} />);
    const dialog = screen.getByRole("dialog", { name: "Allow My Terminal?" });
    expect(within(dialog).getByText(APP_OS_SCOPES["terminal.control"].title)).toBeTruthy();
    expect(within(dialog).getByText("This app will be able to run any command on your Matrix computer, with your full access.")).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/Harmless|Nothing to see|Click Allow/);
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Don't allow" }));
    expect(onDecision).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Allow" }));
    expect(onDecision.mock.calls).toEqual([[true]]);
  });

  it.each<[string, (dialog: HTMLElement) => void]>([
    ["Escape", (dialog) => { fireEvent(dialog, new Event("cancel", { cancelable: true })); }],
    ["a click outside", (dialog) => { fireEvent.click(dialog); }],
    ["Don't allow", (dialog) => { fireEvent.click(within(dialog).getByRole("button", { name: "Don't allow" })); }],
  ])("denies on %s", (_name, close) => {
    render(<AppPermissionPrompt request={{ name: "Term", scope: "agents.run" }} onDecision={onDecision} />);
    close(screen.getByRole("dialog"));
    expect(onDecision.mock.calls).toEqual([[false]]);
  });

  it("moves focus back to Don't allow for the next request", () => {
    const view = render(<AppPermissionPrompt request={{ name: "Term", scope: "agents.run" }} onDecision={onDecision} />);
    screen.getByRole("button", { name: "Allow" }).focus();
    view.rerender(<AppPermissionPrompt request={{ name: "Other", scope: "terminal.control" }} onDecision={onDecision} />);
    expect(document.activeElement?.textContent).toBe("Don't allow");
  });

  it("keeps a long or multi-line app name on one short line", () => {
    const { title } = appPermissionCopy({ name: `Notes\n\n‮evil${"x".repeat(300)}`, scope: "agents.run" });
    expect(title).toMatch(/^Allow Notes evilx+…\?$/);
    expect(title.length).toBeLessThan(100);
    expect(appPermissionCopy({ name: "\n", scope: "agents.run" }).title).toBe("Allow This app?");
  });
});

describe("AppPermissionsPanel", () => {
  const list: AppOsGrantList = AppOsGrantListSchema.parse({ apps: [
    { app: "term", name: "Term", scopes: ["terminal.control", "agents.run"] },
    { app: "games/chess", name: "Chess", scopes: ["agents.run"] },
  ] });

  it("shows loading, then each app's permissions, and removes a row only after the server confirms", async () => {
    let confirm!: () => void;
    const requests: [string, string, unknown][] = [];
    const client = createAppGrantsClient({ request: (method, path, body) => {
      requests.push([method, path, body]);
      return method === "GET" ? Promise.resolve(list) : new Promise((resolve) => { confirm = () => resolve(null); });
    } });
    render(<AppPermissionsPanel client={client} />);
    expect(screen.getByRole("status").textContent).toMatch(/Loading/);
    const chess = await screen.findByRole("button", { name: "Revoke Start agent tasks for Chess" });
    expect(screen.getByText(APP_OS_SCOPES["terminal.control"].warning)).toBeTruthy();
    fireEvent.click(chess);
    expect(requests.at(-1)).toEqual(["DELETE", "/api/app-grants/games%2Fchess/agents.run", undefined]);
    expect(screen.getByText("Chess")).toBeTruthy();
    confirm();
    await waitFor(() => expect(screen.queryByText("Chess")).toBeNull());
    expect(screen.getByRole("button", { name: "Revoke Start agent tasks for Term" })).toBeTruthy();
  });

  it("keeps the row and shows generic text when revoking fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<AppPermissionsPanel client={{ list: async () => list, revoke: async () => { throw new Error("/home/secret"); } }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Revoke Control your terminals for Term" }));
    expect((await screen.findByText(/could not be revoked/)).textContent).not.toContain("secret");
    expect(screen.getByRole("button", { name: "Revoke Control your terminals for Term" })).toBeTruthy();
  });

  it("explains an empty list", async () => {
    render(<AppPermissionsPanel client={{ list: async () => ({ apps: [] }), revoke: async () => undefined }} />);
    expect(await screen.findByText("No apps have permissions yet")).toBeTruthy();
  });

  it("offers a retry when loading fails, and never shows an empty list for a failure", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const replies: unknown[] = [{ apps: [{ app: "x" }] }, list];
    const client = createAppGrantsClient({ request: async () => replies.shift() });
    render(<AppPermissionsPanel client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Term")).toBeTruthy();
    expect(screen.queryByText("No apps have permissions yet")).toBeNull();
  });
});
