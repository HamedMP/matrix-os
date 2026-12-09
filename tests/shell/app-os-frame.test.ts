// @vitest-environment jsdom
import { MessageChannel } from "node:worker_threads";
import { expect, it, vi } from "vitest";
import { MAX_APP_OS_STREAM_BUFFER_BYTES, type AppOsDescription, type AppOsTransport } from "@matrix-os/contracts/app-os";
import { createAppOsFrameBridge } from "../../shell/src/lib/app-os-frame";

const binding = { version: 1, operations: [], installation: "a".repeat(64) };

function viewer(readBinding: () => Promise<AppOsDescription> = async () => binding) {
  const hosts: { dispose: ReturnType<typeof vi.fn> }[] = [];
  const streams: { handlers: Parameters<AppOsTransport["open"]>[2]; close: ReturnType<typeof vi.fn> }[] = [];
  const bridge = createAppOsFrameBridge({
    createHost: () => {
      const host = {
        call: async () => ({ ok: true as const, result: {} }), describe: vi.fn(), dispose: vi.fn(),
        open: async (_operation: string, _input: unknown, handlers: Parameters<AppOsTransport["open"]>[2]) => {
          const close = vi.fn(() => handlers.onClose("closed"));
          streams.push({ handlers, close });
          return { send: vi.fn(), close };
        },
      };
      hosts.push(host);
      return host;
    },
    forgetViewer: vi.fn(), onReplaced: vi.fn(), readBinding,
  });
  const post = (documentKey: string, payload: unknown) => {
    const { port1, port2 } = new MessageChannel();
    const event = new MessageEvent("message", { origin: "null", source: window, data: {
      type: "os:app-os", app: "term", documentKey, documentId: `of ${documentKey}`, payload,
    } });
    Object.defineProperty(event, "ports", { value: [port2] });
    bridge.handleMessage(event, { app: "term", source: window });
    return port1;
  };
  const ask = (documentKey: string) => new Promise((resolve) => {
    const port = post(documentKey, { kind: "call", operation: "a.b", input: {} });
    port.on("message", (data) => { port.close(); resolve(data); });
  });
  return { bridge, hosts, streams, post, ask };
}

it("serves the document of the latest load when the checks of cancelled loads end after it", async () => {
  const answers: ((binding: AppOsDescription) => void)[] = [];
  const { bridge, ask } = viewer(() => new Promise((resolve) => { answers.push(resolve); }));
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

it("ends the previous document as soon as its replacement is shown, and takes nothing more from it", async () => {
  const { bridge, hosts, ask } = viewer();
  const old = await bridge.beginLoad("term");
  bridge.showLoad(old);
  expect(await ask(old)).toMatchObject({ ok: true });
  const next = await bridge.beginLoad("term");
  const later = await bridge.beginLoad("term");
  expect(hosts[0]!.dispose).not.toHaveBeenCalled();
  bridge.showLoad(next);
  expect(hosts[0]!.dispose).toHaveBeenCalledOnce();
  // One message was on its way, and one comes from a document the old page reloaded into.
  expect(await ask(old)).toMatchObject({ ok: false, error: { code: "unavailable" } });
  expect(bridge.installationOf(old)).toBeUndefined();
  expect(hosts).toHaveLength(1);
  expect(await ask(next)).toMatchObject({ ok: true });
  bridge.showLoad(later);
  expect(hosts[1]!.dispose).toHaveBeenCalledOnce();
  expect(await ask(later)).toMatchObject({ ok: true });
});

it("closes only the stream whose page stopped confirming its output", async () => {
  const { bridge, streams, post } = viewer();
  const key = await bridge.beginLoad("term");
  bridge.showLoad(key);
  const open = () => {
    const got: { type: string; reason?: string }[] = [];
    const port = post(key, { kind: "open", operation: "a.b", input: {} });
    port.on("message", (message) => { got.push(message); });
    return { got, port };
  };
  const [slow, reader] = [open(), open()];
  reader.port.on("message", ({ type }: { type: string }) => { if (type === "event") reader.port.postMessage({ type: "ack" }); });
  await vi.waitFor(() => expect(reader.got).toHaveLength(1));
  const deliver = async (event: unknown) => {
    for (const { handlers } of streams) handlers.onEvent(event);
    await new Promise((resolve) => setTimeout(resolve, 2));
  };
  // A snapshot may wait besides the rest.
  await deliver("s".repeat(MAX_APP_OS_STREAM_BUFFER_BYTES));
  // Three bytes each in UTF-8.
  const event = "€".repeat(20_000);
  const fit = Math.floor(MAX_APP_OS_STREAM_BUFFER_BYTES / (60_000 + 2));
  for (let sent = 0; sent < fit; sent++) await deliver(event);
  expect(streams[0]!.close).not.toHaveBeenCalled();
  for (let sent = 0; sent < 3; sent++) await deliver(event);
  await vi.waitFor(() => expect(slow.got.at(-1)).toEqual({ type: "closed", reason: "overflow" }));
  expect(slow.got.filter(({ type }) => type === "event")).toHaveLength(1 + fit);
  expect(streams[0]!.close).toHaveBeenCalledOnce();
  expect(streams[1]!.close).not.toHaveBeenCalled();
  expect(reader.got.filter(({ type }) => type === "event")).toHaveLength(4 + fit);
  reader.port.close();
});
