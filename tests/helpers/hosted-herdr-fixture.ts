import { once } from "node:events";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFrame, HC_FRAME, HcFrameDecoder } from "@matrix-os/herdr-core-client/protocol";
import { createHostedHerdrAdoption } from "../../packages/terminal-runtime/src/hosted-herdr-adoption.js";

export const hostedHerdrFixtureOwner = { ownerId: "user_fixture", runtimeId: JSON.stringify(["fixture-machine", "primary"]) };
const pane = {
  address: "t1j0", created_ms: 1712345678900, state: "live", title: "Unrelated OSC prompt",
  foreground: { name: "codex", pid: 123, argv: ["private argument"] },
  status: { app: "codex", state: "working", title: "Review changes" },
  status_ms: 1712345679000,
  labels: { "herdr.space": "workspace_ops", "herdr.tab": "tab_ci" },
};

export async function hostedHerdrFixture(run: (fixture: {
  root: string;
  create: () => ReturnType<typeof createHostedHerdrAdoption>;
  calls: Array<{ method: string; terminal?: string }>;
  input: string[];
  changeBirth(): void;
  changeCore(): void;
  setReportedProgram(name: string | null): void;
  setGroup(space: string): void;
  expireReport(): void;
  addUnrelatedPane(): void;
  replaceCoreSocket(): Promise<void>;
  mismatchAttach(): void;
  disconnect(): void;
}) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "ws1-adopt-"));
  await mkdir(join(root, "herdr-core"), { mode: 0o700 });
  const calls: Array<{ method: string; terminal?: string }> = [];
  const input: string[] = [];
  const sockets = new Set<Socket>();
  const adopters: ReturnType<typeof createHostedHerdrAdoption>[] = [];
  let birth = pane.created_ms;
  let attachedBirth: number | undefined;
  let core = "01234567";
  let foreground: string | null = pane.foreground.name;
  let space = pane.labels["herdr.space"];
  let statusTime = pane.status_ms;
  let includesUnrelated = false;
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.once("data", (hello: Buffer) => {
      const { id } = JSON.parse(hello.toString());
      socket.write(JSON.stringify({ id, result: { version: "0.1.23", generation: 1, framed: true, features: [] } }) + "\n");
      const decoder = new HcFrameDecoder();
      socket.on("data", (chunk: Buffer) => {
        for (const { channel, kind, payload } of decoder.push(chunk)) {
          if (channel === 1 && kind === HC_FRAME.DATA) input.push(payload.toString());
          if (channel !== 0 || kind !== HC_FRAME.DATA) continue;
          const { id: requestId, method, params } = JSON.parse(payload.toString());
          calls.push({ method, terminal: params?.terminal });
          const reply = (result: unknown) =>
            encodeFrame(0, HC_FRAME.DATA, Buffer.from(JSON.stringify({ id: requestId, result })));
          const current = { ...pane, created_ms: birth, status_ms: statusTime,
            foreground: foreground ? { ...pane.foreground, name: foreground } : null,
            labels: { ...pane.labels, "herdr.space": space },
          };
          if (method === "server.status") socket.write(reply({ core: { id: core } }));
          const unrelated = {
            ...current, address: "t1j2", created_ms: pane.created_ms + 2,
            labels: { ...current.labels, "herdr.tab": "tab_unrelated" },
          };
          if (method === "terminal.get") socket.write(reply(includesUnrelated && params?.terminal === "t1j2" ? unrelated : current));
          if (method === "terminal.list") socket.write(reply({ terminals: includesUnrelated ? [current, unrelated] : [current] }));
          if (method === "terminal.attach") socket.write(Buffer.concat([
            reply({ channel: 1, terminal: { ...current, created_ms: attachedBirth ?? birth } }),
            encodeFrame(1, HC_FRAME.DATA, Buffer.from("original pane replay")),
          ]));
        }
      });
    });
  });
  const endpoint = join(root, "herdr-core", "work.sock");
  const create = () => {
    const adoption = createHostedHerdrAdoption({ homePath: root, runtimeDir: root, sessions: ["work"], uid: process.getuid!() });
    adopters.push(adoption);
    return adoption;
  };
  try {
    server.listen(endpoint);
    await once(server, "listening");
    await run({ root, create, calls, input, changeBirth: () => birth++, changeCore: () => { core = "87654321"; },
      setReportedProgram: (name) => { foreground = name; },
      setGroup: (name) => { space = name; },
      expireReport: () => { statusTime = birth - 1; },
      addUnrelatedPane: () => { includesUnrelated = true; },
      async replaceCoreSocket() {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((done) => server.close(() => done()));
        core = "87654321";
        server.listen(endpoint);
        await once(server, "listening");
      },
      mismatchAttach: () => { attachedBirth = birth + 1; },
      disconnect: () => { for (const socket of sockets) socket.destroy(); } });
  } finally {
    for (const adoption of adopters) adoption.close();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { force: true, recursive: true });
  }
}

export const hostedHerdrFixturePane = { session: "work", address: "t1j0", createdAtMs: pane.created_ms };
