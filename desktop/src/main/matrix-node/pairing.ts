import { spawn } from "node:child_process";

const pairingCode = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
export const matrixNodeId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export type PairingSession = { owner: string; generation: number; token: string };
type ObjectValue = Record<string, unknown>;
type Enroll = (code: string, approve: (code: string) => Promise<void>) => Promise<string>;

function record(value: unknown): ObjectValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Matrix Node reply");
  return value as ObjectValue;
}

async function smallJson(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing pairing response");
  const chunks: Buffer[] = [];
  let length = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      length += result.value.byteLength;
      if (length > 4096) throw new Error("Pairing response too large");
      chunks.push(Buffer.from(result.value));
    }
    return record(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } finally {
    await reader.cancel();
  }
}

export async function pairDesktopMatrixNode(options: {
  origin: string;
  session: PairingSession;
  current: () => PairingSession | null;
  platform: "darwin" | "linux";
  request?: typeof fetch;
  signal: AbortSignal;
  enroll: Enroll;
}): Promise<string> {
  const { session, current, signal } = options;
  const origin = new URL(options.origin);
  if (origin.protocol !== "https:" || origin.origin !== options.origin) {
    throw new Error("Invalid Matrix Node enrollment origin");
  }
  const checkSession = () => {
    signal.throwIfAborted();
    const active = current();
    if (active?.owner !== session.owner || active.generation !== session.generation || active.token !== session.token) {
      throw new Error("Matrix Node pairing session changed");
    }
  };
  const post = async (endpoint: "pair-codes" | "approve", body: object) => {
    checkSession();
    const request = options.request ?? fetch;
    const response = await request(new URL(`/api/auth/compute-enrollments/${endpoint}`, origin), {
      method: "POST",
      headers: { authorization: `Bearer ${session.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
    try {
      checkSession();
      if (!response.ok) throw new Error("Matrix Node enrollment unavailable");
    } catch (error) {
      await response.body?.cancel();
      throw error;
    }
    return smallJson(response);
  };
  const issued = await post("pair-codes", {
    os: options.platform === "darwin" ? "macos" : "linux",
    footprint: "lightweight",
    transport: "ssh",
    browserSidecar: false,
    keepAwake: false,
  });
  const code = issued.userCode;
  if (typeof code !== "string" || !pairingCode.test(code)) throw new Error("Invalid Matrix Node pairing code");
  checkSession();
  let approved = false;
  const nodeId = await options.enroll(code, async received => {
    if (approved || received !== code) throw new Error("Matrix Node returned an unexpected enrollment");
    const result = await post("approve", { userCode: received });
    if (result.status !== "approved") throw new Error("Matrix Node enrollment was not approved");
    approved = true;
  });
  checkSession();
  if (!approved || !matrixNodeId.test(nodeId)) throw new Error("Invalid Matrix Node enrollment result");
  return nodeId;
}

export async function enrollDesktopMatrixNode(
  binary: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  code: string,
  approve: (code: string) => Promise<void>,
): Promise<string> {
  const child = spawn(binary, ["pair", "--pair-stdin", "--json"], {
    env,
    stdio: ["pipe", "pipe", "ignore"],
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    killSignal: "SIGKILL",
  });
  const closed = new Promise<number | null>(resolve => {
    child.once("error", () => { child.stdin.destroy(); });
    child.once("close", resolve);
  });
  child.stdin.on("error", () => { child.kill("SIGKILL"); });
  child.stdin.end(`${code}\n`);
  let pending = "";
  let size = 0;
  let pairedId: string | undefined;
  try {
    for await (const chunk of child.stdout) {
      size += (chunk as Buffer).length;
      if (size > 4096) throw new Error("Matrix Node enrollment output too large");
      pending += (chunk as Buffer).toString("utf8");
      let newline: number;
      while ((newline = pending.indexOf("\n")) !== -1) {
        const event = record(JSON.parse(pending.slice(0, newline)));
        pending = pending.slice(newline + 1);
        if (event.event === "code" && typeof event.userCode === "string") {
          await approve(event.userCode);
        } else if (event.event === "paired" && !pairedId && typeof event.nodeId === "string" && matrixNodeId.test(event.nodeId)) {
          pairedId = event.nodeId;
        } else {
          throw new Error("Invalid Matrix Node enrollment event");
        }
      }
    }
    if (await closed !== 0 || !pairedId || pending) throw new Error("Matrix Node enrollment incomplete");
    return pairedId;
  } finally {
    child.kill("SIGKILL");
    await closed;
  }
}
