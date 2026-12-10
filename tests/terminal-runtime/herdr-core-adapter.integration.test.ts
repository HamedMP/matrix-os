// One test per adapter mapping row against a real, pinned herdr-core (spec 2772 A2).
// Each asserts the observable effect on the core, never the call that was made.
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { createTerminalAgentStatusIndex } from "../../packages/terminal-runtime/src/agent-status.js";
import { terminalTabIncarnation } from "../../packages/terminal-runtime/src/incarnation.js";
import { afterEach, describe, expect, it } from "vitest";
import { HcCallError } from "@matrix-os/herdr-core-client/client";
import { createEngineRoutingAdapter } from "../../packages/terminal-runtime/src/engine-routing-adapter.js";
import { HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { herdrAddressFromPaneId, herdrPaneId } from "../../packages/terminal-runtime/src/herdr-labels.js";
import { createScratchCore, PINNED_HC_VERSION, realHcOrSkip, type ScratchCore } from "./helpers/real-hc.js";

const { hc, skip } = realHcOrSkip();
const SESSION = `matrix-h-${"a".repeat(32)}`;
const OTHER_SESSION = `matrix-h-${"b".repeat(32)}`;
const TAB = `matrix-tab-${"1".repeat(32)}`;
const OTHER_TAB = `matrix-tab-${"2".repeat(32)}`;
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function setup() {
  const core: ScratchCore = await createScratchCore(hc!);
  cleanups.push(() => core.dispose());
  const serving = await core.start();
  const adapter = new HerdrCoreRuntimeAdapter({
    socketPath: core.socketPath,
    homePath: core.root,
    mode: { managed: true, expectedVersion: PINNED_HC_VERSION, startUnit: async () => undefined },
  });
  cleanups.push(async () => adapter.close());
  return { core, adapter, serving };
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

  it("observes an unattached shell's current folder and never carries it to a different pane identity", async () => {
    const { core, adapter } = await setup();
    await mkdir(join(core.root, "two  spaces"));
    const pane = await adapter.createTab(SESSION, { internalName: TAB, cwd: "" });
    const ref = { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"1".repeat(32)}` };
    let tab = { zellijTabName: TAB, zellijPaneId: pane.paneId, status: "running" };
    const index = createTerminalAgentStatusIndex({
      homePath: core.root,
      herdr: adapter,
      store: { listRuntimeWorkspaces: async () => [{ id: ref.workspaceId, zellijSessionName: SESSION, tabs: { [ref.tabId]: tab } }] },
    });
    const readFolder = async () => (await index.agentFacts({ includeCwd: true }))[0]?.folder;
    const incarnation = terminalTabIncarnation(tab);
    await until(async () => (await readFolder())?.cwd === "", "idle shell reports home");
    await adapter.writeToPane(SESSION, pane.paneId, new TextEncoder().encode("cd 'two  spaces'\r"), TAB);
    await until(async () => (await readFolder())?.cwd === "two  spaces", "changed folder without a viewer");
    expect(await readFolder()).toEqual({ cwd: "two  spaces", incarnation });
    expect((await index.agentFacts())[0]).not.toHaveProperty("folder");
    tab = { ...tab, zellijTabName: OTHER_TAB };
    expect(await readFolder()).toBeUndefined();
    tab = { ...tab, zellijTabName: TAB };
    await adapter.writeToPane(SESSION, pane.paneId, new TextEncoder().encode("cd /\r"), TAB);
    await until(async () => (await readFolder()) === undefined, "outside-home folder does not leave the runtime");
  }, 30_000);

  it("writeToPane input appears in read, and dumpPaneText returns the screen", async () => {
    const { core, adapter } = await setup();
    const tab = await adapter.createTab(SESSION, { internalName: TAB, cwd: "", command: ["cat"] });
    await adapter.writeToPane(SESSION, tab.paneId, new TextEncoder().encode("typed-by-matrix\r"), TAB);
    const screen = await until(async () => {
      const text = await adapter.dumpPaneText(SESSION, tab.paneId, false, TAB);
      return text.includes("typed-by-matrix") && text;
    }, "input echoed");
    expect(screen).toContain("typed-by-matrix");
  }, 30_000);

  it("openAttachment replays history lines, delivers output and resizes the program", async () => {
    const { core, adapter } = await setup();
    const tab = await adapter.createTab(SESSION, {
      internalName: TAB, cwd: "", command: ["sh", "-c", "echo before-attach; exec sh"],
    });
    await until(async () => (await adapter.dumpPaneText(SESSION, tab.paneId, true, TAB)).includes("before-attach"), "first output");
    let received = "";
    const attachment = await adapter.openAttachment(SESSION, {
      paneId: tab.paneId, internalName: TAB,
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

  // Fault detected (Codex review of stack #4094, P1-3): the exit event carried no
  // exit code, and the attachment reported a program's exit as a lost connection.
  it("subscribeWorkspace delivers the exit with its code, and only a lost core is a disconnect", async () => {
    const { adapter, serving } = await setup();
    const tab = await adapter.createTab(SESSION, { internalName: TAB, cwd: "", command: ["sh", "-c", "read x; exit 7"] });
    const idle = await adapter.createTab(SESSION, { internalName: OTHER_TAB, cwd: "", command: ["cat"] });
    const events: unknown[] = [];
    const observer = await adapter.subscribeWorkspace(SESSION, { paneIds: [tab.paneId], onEvent: (event) => events.push(event) });
    cleanups.push(() => observer.close());
    const disconnects: string[] = [];
    const attach = (paneId: string, internalName: string) => adapter.openAttachment(SESSION, {
      paneId, internalName, size: { cols: 80, rows: 24 }, onData: () => undefined, onExit: () => { disconnects.push(internalName); },
    });
    const attachment = await attach(tab.paneId, TAB);
    await attach(idle.paneId, OTHER_TAB);
    await attachment.write(new TextEncoder().encode("go\r"));
    await until(async () => events.length > 0, "pane-closed");
    expect(events).toEqual([{ type: "pane-closed", paneId: tab.paneId, exitCode: 7 }]);
    await new Promise((done) => setTimeout(done, 500));
    // The core going away is a lost connection for the terminal still running, never an exit.
    serving.kill("SIGKILL");
    await until(async () => disconnects.length > 0, "disconnect");
    expect(disconnects).toEqual([OTHER_TAB]);
  }, 30_000);

  it("closeTab leaves no process and no listed terminal", async () => {
    const { core, adapter } = await setup();
    const tab = await adapter.createTab(SESSION, { internalName: TAB, cwd: "", command: ["sleep", "300"] });
    const address = herdrAddressFromPaneId(tab.paneId)!;
    const before = await core.hcJson(["get", address]) as { foreground?: { pid?: number } };
    const pid = before.foreground?.pid;
    await adapter.closeTab(SESSION, tab.tabId, TAB);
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
    await adapter.closeTab(SESSION, other.tabId, TAB);
    const listed = await core.hcJson(["ls"]) as Listed;
    expect(listed.terminals.map((t) => t.address)).toContain(herdrAddressFromPaneId(other.paneId));
  }, 30_000);

  // Fault detected (Codex review of stack #4094, P1-1): Close on a herdr tab was
  // unavailable, and a termination the core refused was reported as done.
  it("Close ends the tab's program, and a refused termination fails instead of reporting the tab gone", async () => {
    const { core, adapter } = await setup();
    const tab = await adapter.createTab(SESSION, { internalName: TAB, cwd: "", command: ["sleep", "300"] });
    const address = herdrAddressFromPaneId(tab.paneId)!;
    const refusing = adapter as unknown as { call(method: string, params: Record<string, unknown>): Promise<unknown> };
    const call = refusing.call.bind(adapter);
    refusing.call = async (method, params) => {
      if (method === "terminal.kill" || method === "terminal.rm") throw new HcCallError("refused");
      return call(method, params);
    };
    await expect(adapter.closeTab(SESSION, tab.tabId, TAB)).rejects.toMatchObject({ code: "failed" });
    expect((await core.hcJson(["get", address]) as { state: string }).state).toBe("live");
    refusing.call = call;

    const events: unknown[] = [];
    const observer = await adapter.subscribeWorkspace(SESSION, { paneIds: [tab.paneId], onEvent: (event) => events.push(event) });
    cleanups.push(() => observer.close());
    await createEngineRoutingAdapter({ herdr: adapter }).paneAction!(SESSION, tab.tabId, tab.paneId, { type: "close" }, TAB);
    await until(async () => events.length > 0, "exit event after Close");
    expect((await core.hcJson(["get", address]) as { state: string }).state).toBe("finished");
  }, 30_000);

  // Fault detected (Codex review of stack #4094, P0-3): a saved pane id that now
  // names another terminal was read, attached and typed into by address alone.
  it("never reads, attaches or types into a terminal whose labels are not the tab's own", async () => {
    const { core, adapter } = await setup();
    const sibling = await adapter.createTab(SESSION, { internalName: OTHER_TAB, cwd: "", command: ["cat"] });
    const foreign = await adapter.createTab(OTHER_SESSION, { internalName: TAB, cwd: "", command: ["cat"] });
    const owners = await core.hcJson(["run", "--bg", "--", "sh", "-c", "cat"]) as { address: string };
    const typed = new TextEncoder().encode("stolen-input\r");
    const attach = { size: { cols: 80, rows: 24 }, onData: () => undefined, onExit: () => undefined };
    for (const address of [herdrAddressFromPaneId(sibling.paneId)!, herdrAddressFromPaneId(foreign.paneId)!, owners.address]) {
      const stale = herdrPaneId(address)!;
      await expect(adapter.dumpPaneText(SESSION, stale, false, TAB)).rejects.toMatchObject({ code: "not_found" });
      await expect(adapter.writeToPane(SESSION, stale, typed, TAB)).rejects.toMatchObject({ code: "not_found" });
      await expect(adapter.openAttachment(SESSION, { ...attach, paneId: stale, internalName: TAB })).rejects.toMatchObject({ code: "not_found" });
      expect((await core.hcJson(["read", address]) as { text: string }).text).not.toContain("stolen-input");
    }
    // A stream opened for one tab is not reused, and is closed, once the pane id is asked for as another tab.
    let exited = false;
    await adapter.openAttachment(SESSION, { ...attach, paneId: sibling.paneId, internalName: OTHER_TAB, onExit: () => { exited = true; } });
    await expect(adapter.writeToPane(SESSION, sibling.paneId, typed, TAB)).rejects.toMatchObject({ code: "not_found" });
    await until(async () => exited, "stale stream closed");
    expect(await adapter.dumpPaneText(SESSION, sibling.paneId, false, OTHER_TAB)).not.toContain("stolen-input");
  }, 30_000);

  it("attaches past one client connection's 32 streams, and input still reaches an unattached terminal", async () => {
    const { adapter } = await setup();
    const count = 40;
    const received: string[] = [];
    const tabs = [];
    for (let i = 0; i < count; i += 1) {
      const internalName = `matrix-tab-${String(i).padStart(32, "0")}`;
      const tab = await adapter.createTab(SESSION, { internalName, cwd: "", command: ["cat"] });
      tabs.push(tab);
      received.push("");
      const attachment = await adapter.openAttachment(SESSION, {
        paneId: tab.paneId, internalName, size: { cols: 80, rows: 24 },
        onData: (data) => { received[i] += new TextDecoder().decode(data); },
        onExit: () => undefined,
      });
      cleanups.push(() => attachment.close());
      await attachment.write(new TextEncoder().encode(`echo-${i}\r`));
    }
    await until(async () => received.every((text, i) => text.includes(`echo-${i}`)), "every attachment echoes its own input");
    const spare = await adapter.createTab(SESSION, { internalName: OTHER_TAB, cwd: "", command: ["cat"] });
    await adapter.writeToPane(SESSION, spare.paneId, new TextEncoder().encode("spare-input\r"), OTHER_TAB);
    await until(async () => (await adapter.dumpPaneText(SESSION, spare.paneId, false, OTHER_TAB)).includes("spare-input"), "unattached input");
  }, 60_000);
});
