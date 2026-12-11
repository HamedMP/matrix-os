import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSenderPolicy } from "../../desktop/src/main/ipc/sender-policy";
import { registerLocalProjectCheckoutIpc } from "../../desktop/src/main/project-checkouts/register";

const temporary: string[] = [];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "studio-project-ipc-"));
  temporary.push(root);
  const home = join(root, "home");
  const checkout = join(home, "work");
  await mkdir(checkout, { recursive: true });
  const profileId = vi.fn(async () => "00000000-0000-4000-8000-000000000001");
  const mainUrl = "http://localhost:3000/";
  const terminalUrl = "http://localhost:3000/terminal";
  const mainFrame = {};
  const terminalFrame = {};
  const contents = { isDestroyed: () => false, getURL: () => mainUrl, mainFrame };
  const terminalContents = { isDestroyed: () => false, getURL: () => terminalUrl, mainFrame: terminalFrame };
  const windowFor = (webContents: typeof contents) => ({ isDestroyed: () => false, webContents });
  const authorize = createSenderPolicy({ mainUrl, terminalUrl, mainWindow: () => windowFor(contents), terminalWindow: () => windowFor(terminalContents) });
  const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
  registerLocalProjectCheckoutIpc({ handle: (channel, handler) => { handlers.set(channel, handler); } }, {
    authorize, profileId, directory: join(root, "state"), home,
    listMachines: async () => [{ name: "ci", target: "ci", temporary: false, state: "needs_login" }],
  });
  const invoke = async (channel: string, payload: unknown, event: unknown = { sender: contents, senderFrame: mainFrame }) => (
    handlers.get(channel)!(event, payload)
  );
  return { invoke, home, checkout, root, profileId, terminal: { sender: terminalContents, senderFrame: terminalFrame } };
}

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("mounted account-free checkout IPC", () => {
  it("uses the verified local folder for one checkout and sets home only after accepted open", async () => {
    const { invoke, checkout } = await fixture();
    const resolved = await invoke("studio:project-checkout-resolve", { computerId: "local", path: "work" });
    expect(resolved).toMatchObject({ status: "ok", result: { computerId: "local", path: checkout } });
    expect(await invoke("studio:project-checkout-resolve", { computerId: "local", path: checkout })).toEqual(resolved);
    const { projectId, checkoutId } = (resolved as { result: { projectId: string; checkoutId: string } }).result;
    expect(await invoke("studio:project-checkout-read", { projectId })).toMatchObject({
      status: "ok", result: {
        projectId, homeComputerId: null, checkouts: [{ checkoutId, path: checkout }],
        targets: expect.arrayContaining([{ computerId: "ssh:ci", state: { status: "auth_required", kind: "computer_ssh" } }]),
      },
    });
    expect(await invoke("studio:project-checkout-opened", { projectId, checkoutId, computerId: "local" })).toEqual({
      status: "ok", result: { projectId, homeComputerId: "local" },
    });
  });

  it("declines the terminal window, a symlink outside home and a missing SSH authority", async () => {
    const { invoke, home, checkout, root, profileId, terminal } = await fixture();
    expect(await invoke("studio:project-checkout-resolve", { computerId: "local", path: checkout }, terminal))
      .toEqual({ status: "error", code: "forbidden" });
    expect(profileId).not.toHaveBeenCalled();
    const outside = join(root, "outside");
    await mkdir(outside);
    await symlink(outside, join(home, "escaped"));
    expect(await invoke("studio:project-checkout-resolve", { computerId: "local", path: "escaped" }))
      .toEqual({ status: "error", code: "invalid_destination" });
    expect(await invoke("studio:project-checkout-resolve", { computerId: "ssh:ci", path: checkout }))
      .toEqual({ status: "error", code: "unavailable" });
  });
});
