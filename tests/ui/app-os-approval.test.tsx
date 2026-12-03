// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_OS_SCOPES, AppOsError, AppOsGrantListSchema, AppOsGrantRequestSchema, appOsFailure, type AppOsGrantList, type AppOsGrantRequest, type AppOsScope } from "@matrix-os/contracts/app-os";
import {
  AppPermissionPrompt, AppPermissionsPanel, appPermissionCopy, createAppGrantsClient, createApprovalQueue,
  type AppPermissionAsk, type ApprovalQueue, type ApprovalRequest,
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

const A = "a".repeat(64);
const B = "b".repeat(64);
/** One window whose documents share a viewer, unless the test names another. */
const ask = (queue: ApprovalQueue, documentId: string, scope: AppOsScope, other: Partial<ApprovalRequest> = {}) =>
  queue.request({ viewerId: `viewer-of-${documentId}`, documentId, app: "term", name: "Term", scope, installation: A, since: queue.mark(), ...other });

// Owner outcome: one clear question per app and power, whose answer reaches only who asked.
describe("approval queue", () => {
  it("shows one prompt when two windows ask for one scope, and both continue", async () => {
    const { prompts, grants, queue } = setup();
    const both = Promise.all([ask(queue, "window-1", "terminal.control"), ask(queue, "window-2", "terminal.control")]);
    await flush();
    expect(prompts.map(({ app, scope }) => ({ app, scope }))).toEqual([{ app: "term", scope: "terminal.control" }]);
    prompts[0]!.answer(true);
    expect(await both).toEqual(["granted", "granted"]);
    expect(grants).toEqual([{ app: "term", scope: "terminal.control", installation: A }]);
  });

  it("shows different scopes one after another", async () => {
    const { prompts, queue } = setup();
    const first = ask(queue, "d", "terminal.observe");
    const second = ask(queue, "d", "agents.run");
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
    const control = ask(queue, "d", "terminal.control");
    const observe = ask(queue, "d", "terminal.observe");
    const other = ask(queue, "o", "terminal.observe", { app: "other", name: "Other" });
    await flush();
    prompts[0]!.answer(true);
    expect(await Promise.all([control, observe])).toEqual(["granted", "granted"]);
    await flush();
    expect(prompts.map((prompt) => prompt.app)).toEqual(["term", "other"]);
    expect(grants).toEqual([{ app: "term", scope: "terminal.control", installation: A }]);
    prompts[1]!.answer(false);
    expect(await other).toBe("denied");
  });

  it("grants nothing when the document went away before a late Allow, and a new document is asked again", async () => {
    const { prompts, grants, queue } = setup();
    const old = ask(queue, "before-reload", "terminal.control");
    await flush();
    queue.disposeDocument("before-reload");
    expect(await old).toBe("denied");
    expect(prompts[0]!.signal.aborted).toBe(true);
    const fresh = ask(queue, "after-reload", "terminal.control");
    prompts[0]!.answer(true);
    await flush();
    expect(grants).toEqual([]);
    expect(prompts).toHaveLength(2);
    prompts[1]!.answer(false);
    expect(await fresh).toBe("denied");
  });

  it("keeps the prompt for the other window when one of two closes", async () => {
    const { prompts, grants, queue } = setup();
    const closed = ask(queue, "one", "agents.run");
    const open = ask(queue, "two", "agents.run");
    await flush();
    queue.disposeDocument("one");
    expect(await closed).toBe("denied");
    expect(prompts[0]!.signal.aborted).toBe(false);
    prompts[0]!.answer(true);
    expect(await open).toBe("granted");
    expect(grants).toHaveLength(1);
  });

  it("remembers a denial across reloads of the window, until it closes", async () => {
    const { prompts, queue } = setup();
    const window = { viewerId: "window" };
    const first = ask(queue, "d1", "agents.run", window);
    await flush();
    prompts[0]!.answer(false);
    await first;
    expect(await ask(queue, "d1", "agents.run", window)).toBe("denied");
    queue.disposeDocument("d1");
    expect(await ask(queue, "d2", "agents.run", window)).toBe("denied");
    expect(prompts).toHaveLength(1);
    queue.forgetViewer("window");
    const reopened = ask(queue, "d3", "agents.run", window);
    await flush();
    expect(prompts).toHaveLength(2);
    prompts[1]!.answer(false);
    expect(await reopened).toBe("denied");
  });

  it("remembers a denial for its own app and window only", async () => {
    const { prompts, queue } = setup();
    const first = ask(queue, "d", "agents.run", { viewerId: "v" });
    await flush();
    prompts[0]!.answer(false);
    await first;
    const others = [ask(queue, "d", "agents.run", { viewerId: "v", app: "other" }), ask(queue, "e", "agents.run", { viewerId: "w" })];
    await flush();
    prompts[1]!.answer(true);
    await flush();
    prompts[2]!.answer(true);
    expect(await Promise.all(others)).toEqual(["granted", "granted"]);
  });

  it("never shares an answer between two installations of one app", async () => {
    const { prompts, grants, queue } = setup();
    const viewer = { viewerId: "v" };
    const old = ask(queue, "d", "terminal.control", { ...viewer, installation: A });
    const replaced = ask(queue, "d", "terminal.control", { ...viewer, installation: B });
    const observe = ask(queue, "d", "terminal.observe", { ...viewer, installation: B });
    await flush();
    prompts[0]!.answer(true);
    expect(await old).toBe("granted");
    expect(grants).toEqual([{ app: "term", scope: "terminal.control", installation: A }]);
    await flush();
    prompts[1]!.answer(false);
    expect(await replaced).toBe("denied");
    await flush();
    prompts[2]!.answer(false);
    expect(await observe).toBe("denied");
    const again = ask(queue, "d", "terminal.control", { ...viewer, installation: A });
    await flush();
    expect(prompts).toHaveLength(4);
    queue.disposeDocument("d");
    expect(await again).toBe("denied");
  });

  it("uses an approval saved since the refused request went out, and only a matching one", async () => {
    const { prompts, grants, queue } = setup();
    const since = queue.mark();
    const first = ask(queue, "one", "terminal.control");
    await flush();
    prompts[0]!.answer(true);
    expect(await first).toBe("granted");
    expect(await ask(queue, "two", "terminal.control", { since })).toBe("granted");
    expect(await ask(queue, "two", "terminal.observe", { since })).toBe("granted");
    expect(prompts).toHaveLength(1);
    expect(grants).toHaveLength(1);
    // A request sent after the approval was refused again, so it was revoked. The others match nothing saved.
    const others = [ask(queue, "d", "terminal.control"), ask(queue, "d", "agents.run", { since }),
      ask(queue, "d", "terminal.control", { since, app: "other" }), ask(queue, "d", "terminal.control", { since, installation: B })];
    for (let index = 1; index <= others.length; index++) {
      await flush();
      expect(prompts).toHaveLength(index + 1);
      prompts[index]!.answer(false);
    }
    expect(await Promise.all(others)).toEqual(["denied", "denied", "denied", "denied"]);
  });

  it("answers denied when the app was replaced while the prompt was open", async () => {
    const { prompts, queue } = setup(async () => { throw new AppOsError("conflict"); });
    const request = ask(queue, "d", "agents.run");
    await flush();
    prompts[0]!.answer(true);
    expect(await request).toBe("denied");
  });

  it("denies an unanswered prompt after the timeout and ignores a later Allow", async () => {
    vi.useFakeTimers();
    const { prompts, grants, queue } = setup();
    const request = ask(queue, "d", "agents.run");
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
    const request = ask(queue, "d", "agents.run");
    const refused = expect(request).rejects.toThrow("Approval unavailable");
    await flush();
    prompts[0]!.answer(true);
    await refused;
    const again = ask(queue, "d", "agents.run");
    await flush();
    expect(prompts).toHaveLength(2);
    queue.disposeDocument("d");
    expect(await again).toBe("denied");
  });

  it("never prompts for an ordinary scope", async () => {
    const { prompts, queue } = setup();
    expect(await ask(queue, "d", "terminal.list")).toBe("denied");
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

  it("shows the host's name for the app unchanged", () => {
    const name = `Notes ${"x".repeat(250)}`;
    expect(appPermissionCopy({ name, scope: "agents.run" }).title).toBe(`Allow ${name}?`);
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
      return method === "GET" ? Promise.resolve({ ok: true, result: list }) : new Promise((resolve) => { confirm = () => resolve({ ok: true, result: null }); });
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

  it("says when a broader permission still includes the revoked one, and not otherwise", async () => {
    const held: AppOsGrantList = { apps: [{ app: "term", name: "Term", scopes: ["terminal.observe", "terminal.control"] }] };
    render(<AppPermissionsPanel client={{ list: async () => held, revoke: async () => undefined, onGranted: () => () => undefined }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Revoke Read terminal output for Term" }));
    expect((await screen.findByText(/can still do this/)).textContent)
      .toBe("Read terminal output. Term can still do this through “Control your terminals”. Revoke that permission too to stop it.");
    fireEvent.click(screen.getByRole("button", { name: "Revoke Control your terminals for Term" }));
    await waitFor(() => expect(screen.queryByText(/can still do this/)).toBeNull());
    expect(screen.getByText("No apps have permissions yet")).toBeTruthy();
  });

  it("shows an approval saved while it is open, and not a row revoked while that list was on its way", async () => {
    const held = new Set<"agents.run" | "apps.write">();
    let hold: Promise<void> | null = null;
    const client = createAppGrantsClient({ request: async (method, path, body) => {
      if (method === "POST") held.add((body as { scope: "agents.run" }).scope);
      if (method === "DELETE") held.delete(path.split("/").at(-1) as "agents.run");
      const scopes = [...held];
      if (method === "GET") await hold;
      return { ok: true, result: method === "GET" ? { apps: scopes.length ? [{ app: "term", name: "Term", scopes }] : [] } : null };
    } });
    const view = render(<AppPermissionsPanel client={client} />);
    await screen.findByText("No apps have permissions yet");
    const grant = (scope: "agents.run" | "apps.write") => client.grant({ app: "term", scope, installation: "a".repeat(64) });
    await act(() => grant("agents.run"));
    const revoke = await screen.findByRole("button", { name: "Revoke Start agent tasks for Term" });
    let release!: () => void;
    hold = new Promise((resolve) => { release = resolve; });
    await act(() => grant("apps.write"));
    fireEvent.click(revoke);
    await waitFor(() => expect(held.has("agents.run")).toBe(false));
    await act(async () => { release(); await hold; });
    expect(await screen.findByRole("button", { name: "Revoke Change your apps for Term" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Revoke Start agent tasks for Term" })).toBeNull();
    view.unmount();
    await grant("agents.run");
  });

  it.each<[string, () => unknown]>([
    ["the request fails", () => { throw new Error("/home/secret"); }],
    ["the reply has no result", () => ({ ok: true })],
    ["the gateway refuses", () => ({ ok: false, error: { code: "unavailable", message: "/home/secret" } })],
  ])("keeps the row and shows generic text when %s", async (_name, revoke) => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const client = createAppGrantsClient({ request: async (method) => method === "GET" ? { ok: true, result: list } : revoke() });
    render(<AppPermissionsPanel client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Revoke Control your terminals for Term" }));
    expect((await screen.findByText(/could not be revoked/)).textContent).not.toContain("secret");
    expect(screen.getByRole("button", { name: "Revoke Control your terminals for Term" })).toBeTruthy();
  });

  it("explains an empty list", async () => {
    render(<AppPermissionsPanel client={{ list: async () => ({ apps: [] }), revoke: async () => undefined, onGranted: () => () => undefined }} />);
    expect(await screen.findByText("No apps have permissions yet")).toBeTruthy();
  });

  it("keeps the newest listeners when too many are added", async () => {
    const client = createAppGrantsClient({ request: async () => ({ ok: true, result: {} }) });
    const called: number[] = [];
    for (let index = 0; index < 20; index++) client.onGranted(() => { called.push(index); });
    await client.grant({ app: "term", scope: "terminal.control", installation: "a".repeat(64) });
    expect(called).toEqual(Array.from({ length: 16 }, (_, index) => index + 4));
  });

  it("offers a retry when loading fails, and never shows an empty list for a failure", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const replies: unknown[] = [{ ok: true, result: { apps: [{ app: "x" }] } }, appOsFailure("unavailable"), { ok: true, result: list }];
    const client = createAppGrantsClient({ request: async () => replies.shift() });
    render(<AppPermissionsPanel client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Term")).toBeTruthy();
    expect(screen.queryByText("No apps have permissions yet")).toBeNull();
  });
});
