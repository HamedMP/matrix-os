import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_HARNESS_SOURCE } from "../helpers/qa-fake-harness";

// QA receipt #24e follow-up (ENG-771): qa-env runs the egress watch for the whole fixture window,
// from before the fakes are installed until after uninstall. User outcome: the receipt can show
// that no process in the QA Main gateway tree (gateway, fakes, probes) reached anything but
// loopback. Faults caught: a descendant's non-loopback socket going unrecorded, loopback traffic
// flagged as egress, a gateway restart silently ending the window.
// No real traffic: the non-loopback case is a CONNECTED UDP socket to TEST-NET-1 (192.0.2.1,
// RFC 5737), which sends no packet until written; the kernel lists its remote address.

const WATCH = join(FAKE_HARNESS_SOURCE, "egress-watch.mjs");
let processes: ChildProcess[] = [];
let directory: string | undefined;

afterEach(async () => {
  for (const child of processes) child.kill("SIGKILL");
  processes = [];
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});

/** A stand-in gateway whose CHILD (like a spawned fake or probe) runs `childCode`. */
function standInGateway(childCode: string, gatewayLifetimeMs = 10_000): ChildProcess {
  const gatewayCode = `const { spawn } = require("node:child_process");
    const child = spawn(process.execPath, ["-e", ${JSON.stringify(childCode)}], { stdio: "ignore" });
    setTimeout(() => { child.kill(); process.exit(0); }, ${gatewayLifetimeMs});`;
  const gateway = spawn(process.execPath, ["-e", gatewayCode], { stdio: "ignore" });
  processes.push(gateway);
  return gateway;
}

function watch(pid: number, log: string, durationMs: number): Promise<number | null> {
  const child = spawn(process.execPath, [WATCH, "--gateway-pid", String(pid), "--log", log,
    "--interval-ms", "50", "--duration-ms", String(durationMs)], { stdio: "ignore" });
  processes.push(child);
  return new Promise((done) => child.once("exit", (code) => done(code)));
}

async function events(log: string): Promise<Array<Record<string, any>>> {
  return (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
}

describe("egress watch over the QA Main gateway process tree", () => {
  it("records a descendant's non-loopback socket and exits non-zero", async () => {
    directory = await mkdtemp(join(tmpdir(), "qa-egress-"));
    const log = join(directory, "egress.log");
    const gateway = standInGateway(`const socket = require("node:dgram").createSocket("udp4");
      setTimeout(() => socket.connect(9, "192.0.2.1", () => setTimeout(() => socket.close(), 1500)), 300);`);
    expect(await watch(gateway.pid!, log, 2_500)).toBe(1);
    const recorded = await events(log);
    expect(recorded[0]).toMatchObject({ event: "start", gatewayPid: gateway.pid });
    expect(recorded.filter((event) => event.event === "egress")).toEqual([
      expect.objectContaining({ proto: "udp", remote: "192.0.2.1:9" }),
    ]);
    expect(recorded.at(-1)).toMatchObject({ event: "end", reason: "duration", egress: 1 });
  }, 15_000);

  it("does not flag loopback TCP and UDP", async () => {
    directory = await mkdtemp(join(tmpdir(), "qa-egress-"));
    const log = join(directory, "egress.log");
    const gateway = standInGateway(`const net = require("node:net");
      const server = net.createServer((s) => s.on("data", () => {})).listen(0, "127.0.0.1", () => {
        const client = net.connect(server.address().port, "127.0.0.1");
        const udp = require("node:dgram").createSocket("udp6");
        udp.connect(9, "::1");
        setTimeout(() => { client.destroy(); udp.close(); server.close(); }, 1500);
      });`);
    expect(await watch(gateway.pid!, log, 2_000)).toBe(0);
    const recorded = await events(log);
    expect(recorded.filter((event) => event.event === "egress")).toEqual([]);
    expect(recorded.at(-1)).toMatchObject({ event: "end", reason: "duration", egress: 0 });
    expect(recorded.at(-1)!.socketsSeen).toBeGreaterThan(0);
  }, 15_000);

  it("fails closed when the gateway exits before the window ends", async () => {
    directory = await mkdtemp(join(tmpdir(), "qa-egress-"));
    const log = join(directory, "egress.log");
    const gateway = standInGateway("setInterval(() => {}, 1000);", 500);
    expect(await watch(gateway.pid!, log, 3_000)).toBe(3);
    expect((await events(log)).at(-1)).toMatchObject({ event: "end", reason: "gateway_exited" });
  }, 15_000);

  it("follows the gateway's background Chat jobs, which systemd runs outside the gateway tree", async () => {
    directory = await mkdtemp(join(tmpdir(), "qa-egress-"));
    const log = join(directory, "egress.log");
    const home = join(directory, "home");
    const gateway = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", env: { ...process.env, MATRIX_HOME: home } });
    processes.push(gateway);
    // A matrix-chat-job service: node background-agent-runner.mjs <home>/system/background-agents/<bg>/launch.json,
    // whose descendant (the Codex runner / codex child) opens the socket. It is not a child of the gateway.
    const job = spawn(process.execPath, ["-e", `const { spawn } = require("node:child_process");
      const child = spawn(process.execPath, ["-e", ${JSON.stringify(`const socket = require("node:dgram").createSocket("udp4");
        setTimeout(() => socket.connect(9, "192.0.2.1", () => setTimeout(() => socket.close(), 1500)), 300);`)}], { stdio: "ignore" });
      setTimeout(() => { child.kill(); process.exit(0); }, 4000);`, join(home, "system", "background-agents", "bg_qa", "launch.json")], { stdio: "ignore" });
    processes.push(job);
    expect(await watch(gateway.pid!, log, 2_500)).toBe(1);
    const recorded = await events(log);
    expect(recorded[0]).toMatchObject({ event: "start", followsBackgroundJobs: true });
    expect(recorded.filter((event) => event.event === "egress")).toEqual([
      expect.objectContaining({ proto: "udp", remote: "192.0.2.1:9", via: "background-agent" }),
    ]);
  }, 15_000);
});
