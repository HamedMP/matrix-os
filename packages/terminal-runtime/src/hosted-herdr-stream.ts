import { TerminalTabClientFrameSchema } from "@matrix-os/contracts";
import type { Socket } from "node:net";
import type { HostedHerdrAdoption } from "./hosted-herdr-adoption.js";
import type { HostedHerdrAuthority } from "./hosted-herdr-registry.js";
import type { TerminalRuntimeRequest } from "./socket-protocol.js";
import { TerminalRuntimeError } from "./errors.js";
import { createTerminalOutputHandoff } from "./output-handoff.js";
import { encodeSocketFrame } from "./socket-framing.js";

export async function attachHostedHerdr(
  adoption: HostedHerdrAdoption, authority: HostedHerdrAuthority, socket: Socket,
  input: Extract<TerminalRuntimeRequest, { operation: "Attach" }>["input"],
) {
  const { workspaceId, tabId, expectedIncarnation, size } = input;
  if (!expectedIncarnation || !input.adoptedHerdr) throw new TerminalRuntimeError("invalid_request");
  socket.setTimeout(0);
  const ref = { workspaceId, tabId };
  const revision = 0;
  const resume = input.fromSeq > 0 && input.fromSeq <= 2 ** 48;
  let seq = resume ? input.fromSeq : 0;
  let reset = resume;
  const send = (frame: object) => {
    if (socket.destroyed || socket.writableEnded) return;
    if (socket.writableLength > 1024 * 1024) { socket.destroy(); return; }
    socket.write(encodeSocketFrame({ ...frame, terminalRef: ref, revision }));
  };
  const decoder = new TextDecoder();
  const output = createTerminalOutputHandoff((data) => {
    for (let offset = 0; offset < data.byteLength; offset += 32 * 1024) {
      const text = decoder.decode(data.subarray(offset, offset + 32 * 1024), { stream: true });
      if (!text) continue;
      send({ type: "output", seq: seq++, data: reset ? "\x1bc" + text : text });
      reset = false;
    }
  });
  const viewer = await adoption.attach(authority, ref, expectedIncarnation, size, {
    onData(data) {
      try { output.write(data); }
      catch (error: unknown) {
        socket.destroy();
        throw error;
      }
    },
    onClose: () => { output.dispose(); socket.end(); },
  }, input.adoptedHerdr.observe);
  if (socket.destroyed || socket.writableEnded) {
    viewer.close();
    throw new TerminalRuntimeError("unavailable");
  }
  // A quiet network partition must release the physical viewer even when the PTY is busy.
  let idle: ReturnType<typeof setTimeout>;
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => socket.destroy(), 90_000);
    idle.unref();
  };
  touch();
  socket.once("close", () => { clearTimeout(idle); viewer.close(); });
  send({ type: "attached", incarnation: expectedIncarnation, canonicalSize: size, nextSeq: seq, capabilities: ["binary-input-v1"] });
  // Each direct Herdr attach starts with a fresh terminal paint.
  const fromSeq = seq;
  send({ type: "replay-start", fromSeq });
  output.flush();
  send({ type: "replay-end", nextSeq: seq, toSeq: seq > fromSeq ? seq - 1 : null });
  return async (raw: unknown) => {
    const frame = TerminalTabClientFrameSchema.parse(raw);
    if (frame.terminalRef.workspaceId !== workspaceId || frame.terminalRef.tabId !== tabId) {
      throw new TerminalRuntimeError("invalid_request");
    }
    touch();
    if (frame.type === "input") await viewer.write(Buffer.from(frame.data));
    if (frame.type === "binary") await viewer.write(Buffer.from(frame.dataBase64, "base64"));
    if (frame.type === "resize" && frame.mode === "hard") await viewer.resize(frame.size);
    if (frame.type === "scroll-query" || frame.type === "scroll-to") send({ type: "scroll-state", state: null });
    if (frame.type === "ping") send({ type: "pong" });
    if (frame.type === "detach") viewer.close();
  };
}
