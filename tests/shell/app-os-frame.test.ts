// @vitest-environment jsdom
import { MessageChannel } from "node:worker_threads";
import { expect, it, vi } from "vitest";
import type { AppOsDescription } from "@matrix-os/contracts/app-os";
import { createAppOsFrameBridge } from "../../shell/src/lib/app-os-frame";

it("serves the document of the latest load when the checks of cancelled loads end after it", async () => {
  const answers: ((binding: AppOsDescription) => void)[] = [];
  const binding = { version: 1, operations: [], installation: "a".repeat(64) };
  const call = vi.fn(async () => ({ ok: true as const, result: {} }));
  const replaced = vi.fn();
  const bridge = createAppOsFrameBridge({
    createHost: () => ({ call, describe: vi.fn(), open: vi.fn(), dispose: vi.fn() }), forgetViewer: vi.fn(), onReplaced: replaced,
    readBinding: () => new Promise((resolve) => { answers.push(resolve); }),
  });
  const ask = async (documentKey: string) => {
    const { port1, port2 } = new MessageChannel();
    const answer = new Promise((resolve) => { port1.on("message", (data) => { port1.close(); resolve(data); }); });
    const event = new MessageEvent("message", { origin: "null", source: window, data: {
      type: "os:app-os", app: "term", documentKey, documentId: `of ${documentKey}`, payload: { kind: "call", operation: "a.b", input: {} },
    } });
    Object.defineProperty(event, "ports", { value: [port2] });
    bridge.handleMessage(event, { app: "term", source: window });
    return answer;
  };
  const shown = bridge.beginLoad("term");
  answers.shift()!(binding);
  bridge.showLoad(await shown);
  const loads = Array.from({ length: 6 }, () => bridge.beginLoad("term"));
  const latest = loads.at(-1)!;
  answers.pop()!(binding);
  const key = await latest;
  for (const answer of answers) answer(binding);
  await Promise.all(loads);
  expect(await ask(await shown)).toMatchObject({ ok: true });
  bridge.showLoad(key);
  expect(await ask(key)).toMatchObject({ ok: true });
  expect(bridge.installationOf(key)).toBe(binding.installation);
  // A document of a cancelled load cannot ask the viewer to load again.
  expect(bridge.installationOf(await loads[0]!)).toBeUndefined();
});
