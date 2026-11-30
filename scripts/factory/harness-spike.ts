#!/usr/bin/env tsx
/**
 * Live harness idle-signal spike (spec 2730 task B1). Run it inside a Matrix
 * terminal on the computer to test (a factory computer for full-auto mode):
 *
 *   pnpm exec tsx scripts/factory/harness-spike.ts --harness claude [--mode full_auto|interactive] [--model <id>]
 *
 * It starts the harness in a new tab through this machine's gateway (local
 * terminal-agent token, loopback only), watches the agent status, types a
 * message while the agent is working, and prints the observation. Record a
 * pass in `packages/gateway/src/factory/runner/harness-support.ts`
 * (`HARNESS_SPIKE_RESULTS`) with the date and harness version.
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { FACTORY_HARNESSES, type FactoryHarness } from "@matrix-os/contracts/factory";
import { buildHarnessArgv, type FactoryCommandMode } from "../../packages/gateway/src/factory/runner/harness-commands.js";
import { runHarnessSpike, type HarnessSpikePort } from "../../packages/gateway/src/factory/runner/harness-spike.js";
import { harnessPassesSpike, harnessSpikeFailure } from "../../packages/gateway/src/factory/runner/harness-support.js";
import type { FactoryTabStatus } from "../../packages/gateway/src/factory/runner/terminal-port.js";

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<void> {
  const harness = flag("harness") as FactoryHarness | undefined;
  if (!harness || !(FACTORY_HARNESSES as readonly string[]).includes(harness)) {
    throw new Error(`Pass --harness ${FACTORY_HARNESSES.join("|")}`);
  }
  const mode = (flag("mode") ?? "interactive") as FactoryCommandMode;
  if (mode !== "full_auto" && mode !== "interactive") throw new Error("Pass --mode full_auto|interactive");
  const home = process.env.MATRIX_HOME || process.env.HOME || homedir();
  const token = (await readFile(join(home, ".cache", "matrix", "terminal-agent.token"), "utf8")).trim();
  const port = /^[1-9][0-9]{0,4}$/.test(process.env.PORT ?? "") ? process.env.PORT : "4000";
  const base = `http://127.0.0.1:${port}/api/terminal`;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

  async function call(path: string, init: { method?: string; body?: unknown } = {}): Promise<unknown> {
    const response = await fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(70_000),
    });
    if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path} returned ${response.status}`);
    return response.json();
  }
  const tabPath = (ref: { workspaceId: string; tabId: string }) => `/workspaces/${ref.workspaceId}/tabs/${ref.tabId}`;

  const spikePort: HarnessSpikePort = {
    async start(name, firstTask) {
      const result = await call("/agents/run", {
        method: "POST",
        body: { name: `spike ${name}`, cwd: "", argv: buildHarnessArgv(name, flag("model") ?? null, mode), task: firstTask, noParent: true },
      }) as { ref: { workspaceId: string; tabId: string }; firstMessage?: { sent: boolean } };
      return { ref: result.ref, firstMessageSent: result.firstMessage?.sent === true };
    },
    async status(ref): Promise<FactoryTabStatus> {
      const facts = await call(tabPath(ref)) as { state: string; agentStatus?: FactoryTabStatus };
      return facts.state === "finished" ? "exited" : facts.agentStatus ?? "unknown";
    },
    async screen(ref) {
      return (await call(`${tabPath(ref)}/read?lines=60`) as { screen: string; history: string }).screen;
    },
    async send(ref, text) {
      await call(`${tabPath(ref)}/send`, { method: "POST", body: { text } });
    },
    async stop(ref) {
      await call(`${tabPath(ref)}/interrupt`, { method: "POST", body: {} });
    },
  };

  const observation = await runHarnessSpike({ port: spikePort, harness, log: (line) => console.log(`[spike] ${line}`) });
  console.log(JSON.stringify({ observation, mode, passed: harnessPassesSpike(observation), failure: harnessSpikeFailure(observation) }, null, 2));
  process.exitCode = harnessPassesSpike(observation) ? 0 : 1;
}

main().catch((error: unknown) => {
  console.error(`[spike] ${error instanceof Error ? error.message : "failed"}`);
  process.exitCode = 2;
});
