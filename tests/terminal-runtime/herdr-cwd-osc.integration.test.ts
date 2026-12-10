import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { createTerminalAgentStatusIndex } from "../../packages/terminal-runtime/src/agent-status.js";
import { HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { createScratchCore, PINNED_HC_VERSION, realHcOrSkip } from "./helpers/real-hc.js";

const { hc, skip } = realHcOrSkip();
const session = `matrix-h-${"a".repeat(32)}`;
const internalName = `matrix-tab-${"b".repeat(32)}`;
const workspaceId = `tws_${"c".repeat(32)}`;
const tabId = `tt_${"d".repeat(32)}`;

describe.skipIf(skip)("Herdr cwd shell reports", () => {
  it("observes a live OSC 7 report on a verified pane and falls back when the report expires", async () => {
    const core = await createScratchCore(hc!);
    const adapter = new HerdrCoreRuntimeAdapter({
      socketPath: core.socketPath, homePath: core.root,
      mode: { managed: true, expectedVersion: PINNED_HC_VERSION, startUnit: async () => undefined },
    });
    try {
      await core.start();
      const pane = await adapter.createTab(session, { internalName, cwd: "" });
      const folder = join(core.root, "two  spaces");
      await mkdir(folder);
      const index = createTerminalAgentStatusIndex({
        homePath: core.root, herdr: adapter,
        store: { listRuntimeWorkspaces: async () => [{
          id: workspaceId, zellijSessionName: session,
          tabs: { [tabId]: { zellijTabName: internalName, zellijPaneId: pane.paneId, status: "running" } },
        }] },
      });
      const readFolder = async () => (await index.agentFacts({ includeCwd: true }))[0]?.folder?.cwd;
      await expect.poll(readFolder, { timeout: 5_000 }).toBe("");
      const attachment = await adapter.openAttachment(session, {
        paneId: pane.paneId, internalName, size: { rows: 24, cols: 80 },
        onData() {}, onExit() {},
      });
      try {
        const uri = pathToFileURL(folder).toString();
        await attachment.write(new TextEncoder().encode(`printf '\\033]7;%s\\007' '${uri}'\r`));
        await expect.poll(readFolder, { timeout: 1_000, interval: 25 }).toBe("two  spaces");
        await expect.poll(readFolder, { timeout: 4_000 }).toBe("");
      } finally {
        await attachment.close();
      }
    } finally {
      adapter.close();
      await core.dispose();
    }
  }, 20_000);
});
