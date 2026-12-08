// One test per adapter mapping row against a real, pinned herdr-core (spec 2772 A2).
// Each asserts the observable effect on the core, never the call that was made.
import { realpath } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { herdrAddressFromPaneId } from "../../packages/terminal-runtime/src/herdr-labels.js";
import { createScratchCore, PINNED_HC_VERSION, realHcOrSkip, type ScratchCore } from "./helpers/real-hc.js";

const { hc, skip } = realHcOrSkip();
const SESSION = `matrix-h-${"a".repeat(32)}`;
const OTHER_SESSION = `matrix-h-${"b".repeat(32)}`;
const TAB = `matrix-tab-${"1".repeat(32)}`;
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function setup() {
  const core: ScratchCore = await createScratchCore(hc!);
  cleanups.push(() => core.dispose());
  await core.start();
  const adapter = new HerdrCoreRuntimeAdapter({
    socketPath: core.socketPath,
    homePath: core.root,
    mode: { managed: true, expectedVersion: PINNED_HC_VERSION, startUnit: async () => undefined },
  });
  cleanups.push(async () => adapter.close());
  return { core, adapter };
}

async function until<T>(check: () => Promise<T | undefined | false>, label: string, ms = 8_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

type Listed = { terminals: Array<{ address: string; state: string; labels?: Record<string, string> }> };

describe.skipIf(skip)("HerdrCoreRuntimeAdapter on a real core", () => {
  it("createTab makes a labelled terminal that hc list shows", async () => {
    const { core, adapter } = await setup();
    await adapter.ensureSession();
    const tab = await adapter.createTab(SESSION, { internalName: TAB, cwd: "" });
    const listed = await core.hcJson(["ls"]) as Listed;
    const address = herdrAddressFromPaneId(tab.paneId);
    expect(listed.terminals.map((t) => t.address)).toContain(address);
    const own = await core.hcJson(["get", address!]) as { labels: Record<string, string>; cwd: string };
    expect(own.labels).toMatchObject({ "matrix.owner": "matrix", "matrix.workspace": SESSION, "matrix.tab": TAB });
    expect(own.cwd).toBe(await realpath(core.root));
    await expect(adapter.findTabByInternalName(SESSION, TAB)).resolves.toEqual(tab);
  }, 30_000);

  it("writeToPane input appears in read, and dumpPaneText returns the screen", async () => {
    const { core, adapter } = await setup();
    const tab = await adapter.createTab(SESSION, { internalName: TAB, cwd: "", command: ["cat"] });
    await adapter.writeToPane(SESSION, tab.paneId, new TextEncoder().encode("typed-by-matrix\r"));
    const screen = await until(async () => {
      const text = await adapter.dumpPaneText(SESSION, tab.paneId, false);
      return text.includes("typed-by-matrix") && text;
    }, "input echoed");
    expect(screen).toContain("typed-by-matrix");
  }, 30_000);

  it("openAttachment replays history lines, delivers output and resizes the program", async () => {
    const { core, adapter } = await setup();
    const tab = await adapter.createTab(SESSION, {
      internalName: TAB, cwd: "", command: ["sh", "-c", "echo before-attach; exec sh"],
    });
    await until(async () => (await adapter.dumpPaneText(SESSION, tab.paneId, true)).includes("before-attach"), "first output");
    let received = "";
    const attachment = await adapter.openAttachment(SESSION, {
      paneId: tab.paneId,
      size: { cols: 97, rows: 31 },
      onData: (data) => { received += new TextDecoder().decode(data); },
      onExit: () => undefined,
    });
    cleanups.push(() => attachment.close());
    await until(async () => received.includes("before-attach"), "history replay");
    await attachment.write(new TextEncoder().encode("tput cols\r"));
    await until(async () => received.includes("97"), "tput cols reports the attach width");
    await attachment.resize(120, 40);
    received = "";
    await attachment.write(new TextEncoder().encode("tput cols\r"));
    await until(async () => received.includes("120"), "resize changes tput cols");
  }, 30_000);

  it("subscribeWorkspace delivers an exit event, and the attachment reports the exit code", async () => {
    const { core, adapter } = await setup();
    const tab = await adapter.createTab(SESSION, { internalName: TAB, cwd: "", command: ["sh", "-c", "read x; exit 7"] });
    const events: unknown[] = [];
    const observer = await adapter.subscribeWorkspace(SESSION, { paneIds: [tab.paneId], onEvent: (event) => events.push(event) });
    cleanups.push(() => observer.close());
    let exitCode: number | null | undefined;
    const attachment = await adapter.openAttachment(SESSION, {
      paneId: tab.paneId, size: { cols: 80, rows: 24 }, onData: () => undefined, onExit: (code) => { exitCode = code; },
    });
    await attachment.write(new TextEncoder().encode("go\r"));
    await until(async () => events.length > 0, "pane-closed");
    expect(events).toEqual([{ type: "pane-closed", paneId: tab.paneId }]);
    await until(async () => exitCode !== undefined, "attachment exit");
    expect(exitCode).toBe(7);
  }, 30_000);

  it("closeTab leaves no process and no listed terminal", async () => {
    const { core, adapter } = await setup();
    const tab = await adapter.createTab(SESSION, { internalName: TAB, cwd: "", command: ["sleep", "300"] });
    const address = herdrAddressFromPaneId(tab.paneId)!;
    const before = await core.hcJson(["get", address]) as { foreground?: { pid?: number } };
    const pid = before.foreground?.pid;
    await adapter.closeTab(SESSION, tab.tabId);
    const listed = await core.hcJson(["ls", "--all"]) as Listed;
    expect(listed.terminals.map((t) => t.address)).not.toContain(address);
    if (pid) {
      await until(async () => {
        try { process.kill(pid, 0); return false; } catch (error: unknown) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
      }, "process gone");
    }
  }, 30_000);

  it("ignores unlabeled herdr terminals (E6): never listed, found or closed", async () => {
    const { core, adapter } = await setup();
    const owners = await core.hcJson(["run", "--bg", "--name", "owners-own", "--", "sh", "-c", "sleep 300"]) as { address: string };
    await until(async () => ((await core.hcJson(["ls"])) as Listed).terminals.length === 1, "owner's terminal live");
    const tab = await adapter.createTab(SESSION, { internalName: TAB, cwd: "" });
    await expect(adapter.findTabsByInternalName(SESSION, [TAB, "owners-own"])).resolves.toEqual({ [TAB]: tab });
    await adapter.deleteSession(SESSION);
    const listed = await core.hcJson(["ls"]) as Listed;
    expect(listed.terminals.map((t) => t.address)).toEqual([owners.address]);
  }, 30_000);

  it("closeTab never ends another workspace's terminal", async () => {
    const { core, adapter } = await setup();
    const other = await adapter.createTab(OTHER_SESSION, { internalName: TAB, cwd: "", command: ["sleep", "300"] });
    await adapter.closeTab(SESSION, other.tabId);
    const listed = await core.hcJson(["ls"]) as Listed;
    expect(listed.terminals.map((t) => t.address)).toContain(herdrAddressFromPaneId(other.paneId));
  }, 30_000);

  it("attaches past one client connection's 32 streams, and input still reaches an unattached terminal", async () => {
    const { adapter } = await setup();
    const count = 40;
    const received: string[] = [];
    const tabs = [];
    for (let i = 0; i < count; i += 1) {
      const tab = await adapter.createTab(SESSION, {
        internalName: `matrix-tab-${String(i).padStart(32, "0")}`, cwd: "", command: ["cat"],
      });
      tabs.push(tab);
      received.push("");
      const attachment = await adapter.openAttachment(SESSION, {
        paneId: tab.paneId, size: { cols: 80, rows: 24 },
        onData: (data) => { received[i] += new TextDecoder().decode(data); },
        onExit: () => undefined,
      });
      cleanups.push(() => attachment.close());
      await attachment.write(new TextEncoder().encode(`echo-${i}\r`));
    }
    await until(async () => received.every((text, i) => text.includes(`echo-${i}`)), "every attachment echoes its own input");
    const spare = await adapter.createTab(SESSION, { internalName: `matrix-tab-${"f".repeat(32)}`, cwd: "", command: ["cat"] });
    await adapter.writeToPane(SESSION, spare.paneId, new TextEncoder().encode("spare-input\r"));
    await until(async () => (await adapter.dumpPaneText(SESSION, spare.paneId, false)).includes("spare-input"), "unattached input");
  }, 60_000);
});
