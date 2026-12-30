// Detects (Greptile on #4087): herdr tabs are uncapped (spec 2772 E4), but a
// workspace past 2,048 terminals failed its lists and its exit observer. The
// 2,049th launch started its program, failed, and its rollback failed too, so
// the program kept running with no tab. Workspace reads, the observer and
// cleanup must work at any size the core's own frame bound allows.
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HcCallError, type HcSocket } from "@matrix-os/herdr-core-client/client";
import { followWorkspaceExits, HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { HERDR_LABEL, herdrTabIdToAddress, matrixTabLabels } from "../../packages/terminal-runtime/src/herdr-labels.js";

const WS = `matrix-h-${"a".repeat(32)}`;
const OTHER = `matrix-h-${"b".repeat(32)}`;
const COUNT = 2_049;

function terminalsFor(sessionName: string, count: number, state: "live" | "finished" = "live") {
  return Array.from({ length: count }, (_, index) => ({
    address: herdrTabIdToAddress(index + 1),
    state,
    exit_code: state === "finished" ? 0 : null,
    labels: matrixTabLabels(sessionName, `tab-${index + 1}`),
  }));
}

const adapters: HerdrCoreRuntimeAdapter[] = [];
afterEach(() => { for (const adapter of adapters.splice(0)) adapter.close(); });

/** A core holding `list`; kill and rm change it, so `end` sees what a real core would show. */
function adapterOver(list: Array<{ address: string; state: string; labels: Record<string, string> }>) {
  const adapter = new HerdrCoreRuntimeAdapter({ socketPath: "/nonexistent/hc.sock", homePath: "/nonexistent", mode: { managed: false } } as never);
  adapters.push(adapter);
  const ended: string[] = [];
  vi.spyOn(adapter as unknown as { call: (method: string, params: Record<string, unknown>) => Promise<unknown> }, "call")
    .mockImplementation(async (method, params) => {
      if (method === "terminal.list") {
        const workspace = (params.labels as Record<string, string>)[HERDR_LABEL.workspace];
        return { terminals: list.filter((terminal) => terminal.labels[HERDR_LABEL.workspace] === workspace) };
      }
      const index = list.findIndex((terminal) => terminal.address === params.terminal);
      if (index < 0) throw new HcCallError("not_found");
      if (method === "terminal.get") return list[index];
      if (method === "terminal.kill") { ended.push(list[index]!.address); list[index]!.state = "finished"; }
      if (method === "terminal.rm") list.splice(index, 1);
      return {};
    });
  return { adapter, ended };
}

describe("herdr workspace past 2,048 terminals", () => {
  it("closes a tab, so a failed launch can always be rolled back", async () => {
    const list = terminalsFor(WS, COUNT);
    const { adapter, ended } = adapterOver(list);
    await adapter.closeTab(WS, COUNT, `tab-${COUNT}`);
    expect(ended).toEqual([herdrTabIdToAddress(COUNT)]);
    expect(list).toHaveLength(COUNT - 1);
  });

  it("still never ends another workspace's terminal (E6)", async () => {
    const { adapter, ended } = adapterOver(terminalsFor(OTHER, 3));
    await adapter.closeTab(WS, 2, "tab-2");
    expect(ended).toEqual([]);
  });

  it("finds its tabs and deletes the whole workspace", async () => {
    const list = terminalsFor(WS, COUNT);
    const { adapter, ended } = adapterOver(list);
    await expect(adapter.findTabsByInternalName(WS, [`tab-${COUNT}`])).resolves.toEqual({
      [`tab-${COUNT}`]: { tabId: COUNT, paneId: `terminal_${COUNT}` },
    });
    await adapter.deleteSession(WS);
    expect(ended).toHaveLength(COUNT);
    expect(list).toEqual([]);
  });

  it("opens the exit observer and reports the finished terminals of its snapshot", async () => {
    const socket = new EventEmitter() as EventEmitter & HcSocket;
    socket.destroy = () => undefined;
    socket.write = (data: string | Uint8Array) => {
      const request = JSON.parse(String(data)) as { id: number };
      const result = request.id === 1 ? {} : { terminals: terminalsFor(WS, COUNT, "finished") };
      queueMicrotask(() => socket.emit("data", Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: request.id, result })}\n`)));
      return true;
    };
    const finished: string[] = [];
    const observer = await followWorkspaceExits({
      open: () => socket, labels: {}, timeoutMs: 1_000, onFinished: (address) => { finished.push(address); },
    });
    await observer.close();
    expect(finished).toHaveLength(COUNT);
    expect(finished.at(-1)).toBe(herdrTabIdToAddress(COUNT));
  });
});
