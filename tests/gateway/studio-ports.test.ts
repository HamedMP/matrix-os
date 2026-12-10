// Figma 17.3 Ports: the owner's dev servers listening on this computer. Faults detected: other users' or root
// processes exposed, non-loopback binds or established connections listed, the gateway itself listed, system
// ports (<1024) listed, unbounded output, raw errors leaked, and the route open to non-owners or with the flag off.
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { StudioPortsResponseSchema, STUDIO_PORTS_MAX } from "@matrix-os/contracts/studio";
import {
  createStudioPortsRoutes,
  devServerLabel,
  listLinuxListeningPorts,
  parseLsofListen,
  parseProcNetTcp,
  type LinuxProcReader,
} from "../../packages/gateway/src/studio-ports/listening-ports.js";

// /proc/net/tcp rows: sl, local_address, rem_address, st (0A = LISTEN, 01 = ESTABLISHED), …, uid, timeout, inode.
const row = (local: string, state: string, inode: number) =>
  `   0: ${local} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0000000000000000 100 0 0 10 0`;
const TCP = [
  "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
  row("0100007F:1435", "0A", 1001), // 127.0.0.1:5173 LISTEN (vite, ours)
  row("00000000:0BB8", "0A", 1002), // 0.0.0.0:3000 LISTEN (next, ours)
  row("0100007F:1F90", "0A", 1003), // 127.0.0.1:8080 LISTEN (root's process)
  row("0A00000A:1F91", "0A", 1004), // 10.0.0.10:8081 LISTEN on a LAN address: not loopback
  row("0100007F:0016", "0A", 1005), // 127.0.0.1:22 system port
  row("0100007F:2328", "01", 1006), // 127.0.0.1:9000 ESTABLISHED, not listening
  row("0100007F:2329", "0A", 1007), // 127.0.0.1:9001 the gateway itself
].join("\n");
const TCP6 = [
  "  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
  `   0: 00000000000000000000000001000000:1A0B 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 1008 1 0000000000000000 100 0 0 10 0`, // [::1]:6667 LISTEN (python http.server, ours)
].join("\n");

function fakeProc(): LinuxProcReader {
  const processes: Record<string, { uid: number; comm: string; cmdline: string; fds: number[] }> = {
    "100": { uid: 1000, comm: "node", cmdline: "node\0/home/u/app/node_modules/.bin/vite\0--port\u00005173", fds: [1001] },
    "101": { uid: 1000, comm: "next-server (v1", cmdline: "next-server\0", fds: [1002] },
    "102": { uid: 0, comm: "nginx", cmdline: "nginx: master", fds: [1003] },
    "103": { uid: 1000, comm: "node", cmdline: "node\0gateway.js", fds: [1007] },
    "104": { uid: 1000, comm: "python3", cmdline: "python3\0-m\0http.server\u00006667", fds: [1008] },
  };
  return {
    async read(path) {
      if (path === "/proc/net/tcp") return TCP;
      if (path === "/proc/net/tcp6") return TCP6;
      const m = /^\/proc\/(\d+)\/(comm|cmdline)$/.exec(path);
      if (m && processes[m[1]!]) return m[2] === "comm" ? `${processes[m[1]!]!.comm}\n` : processes[m[1]!]!.cmdline;
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    },
    async pids() { return Object.keys(processes); },
    async ownerUid(pid) { const p = processes[pid]; if (!p) throw new Error("gone"); return p.uid; },
    async socketInodes(pid) { return processes[pid]?.fds ?? []; },
  };
}

describe("parseProcNetTcp", () => {
  it("keeps LISTEN sockets bound to loopback or any address and decodes the port", () => {
    const rows = parseProcNetTcp(TCP, 4);
    expect(rows.map((entry) => entry.port)).toEqual([5173, 3000, 8080, 22, 9001]);
    expect(rows.find((entry) => entry.port === 5173)?.inode).toBe(1001);
    expect(parseProcNetTcp(TCP6, 6)).toEqual([{ port: 6667, inode: 1008 }]);
  });
});

describe("listLinuxListeningPorts", () => {
  it("lists only the gateway user's dev servers, labelled, sorted, without the gateway or system ports", async () => {
    const ports = await listLinuxListeningPorts({ proc: fakeProc(), uid: 1000, selfPid: 103 });
    expect(ports).toEqual([
      { port: 3000, label: "next", url: "http://localhost:3000" },
      { port: 5173, label: "vite", url: "http://localhost:5173" },
      { port: 6667, label: "python http.server", url: "http://localhost:6667" },
    ]);
  });

  it("leaves out ports in the OS's ephemeral range: tools bind those at random, dev servers use fixed ports", async () => {
    const proc = fakeProc();
    const tcp = ["  header", row("0100007F:1435", "0A", 1001), row("0100007F:8AE1", "0A", 1009)].join("\n"); // 5173, 35553
    const ports = await listLinuxListeningPorts({
      proc: { ...proc, read: async (path) => (path === "/proc/net/tcp" ? tcp : path === "/proc/net/tcp6" ? ""
        : path === "/proc/sys/net/ipv4/ip_local_port_range" ? "32768\t60999\n" : proc.read(path)),
        socketInodes: async (pid) => (pid === "100" ? [1001, 1009] : []) },
      uid: 1000, selfPid: 1,
    });
    expect(ports.map((entry) => entry.port)).toEqual([5173]);
  });

  it("stops at the cap", async () => {
    const proc = fakeProc();
    const many = ["  header", ...Array.from({ length: 80 }, (_, index) => row(`0100007F:${(10_000 + index).toString(16).toUpperCase().padStart(4, "0")}`, "0A", 5000 + index))].join("\n");
    const ports = await listLinuxListeningPorts({
      proc: { ...proc, read: async (path) => (path === "/proc/net/tcp" ? many : path === "/proc/net/tcp6" ? "" : proc.read(path)),
        pids: async () => ["200"], ownerUid: async () => 1000, socketInodes: async () => Array.from({ length: 80 }, (_, index) => 5000 + index) },
      uid: 1000, selfPid: 1,
    });
    expect(ports).toHaveLength(STUDIO_PORTS_MAX);
  });
});

describe("devServerLabel", () => {
  it("names common dev servers from the command line, else the process name", () => {
    expect(devServerLabel("node", "node\0/x/node_modules/.bin/vite")).toBe("vite");
    expect(devServerLabel("node", "node\0/x/node_modules/next/dist/bin/next\0dev")).toBe("next");
    expect(devServerLabel("bun", "bun\0run\0dev")).toBe("bun");
    expect(devServerLabel("postgres", "postgres\0-D\0/data")).toBe("postgres");
    // A thread name in comm ("MainThread") is not a program: the command line's program name is.
    expect(devServerLabel("MainThread", "/usr/lib/jvm/bin/java\0-jar\0app.jar")).toBe("java");
  });
});

describe("parseLsofListen (macOS)", () => {
  it("reads lsof -F pcn output for the gateway user's processes", () => {
    const out = ["p501", "cnode", "n127.0.0.1:5173", "n*:3000", "p502", "cpython3", "n[::1]:8000", "n192.168.1.4:9000"].join("\n");
    expect(parseLsofListen(out)).toEqual([
      { pid: 501, command: "node", port: 5173 },
      { pid: 501, command: "node", port: 3000 },
      { pid: 502, command: "python3", port: 8000 },
    ]);
  });
});

describe("GET /api/studio/ports", () => {
  const owner = { userId: "owner-1", source: "configured" as const };
  function app(options: { principal?: typeof owner | null; flag?: boolean; list?: () => Promise<Array<{ port: number; label: string; url: string }>> } = {}) {
    const hono = new Hono();
    hono.route("/", createStudioPortsRoutes({
      principal: () => (options.principal === undefined ? owner : options.principal),
      isOwner: (principal) => principal.userId === "owner-1",
      flagOn: async () => options.flag ?? true,
      list: options.list ?? (async () => [{ port: 5173, label: "vite", url: "http://localhost:5173" }]),
    }));
    return hono;
  }

  it("answers the owner with schema-valid ports and no caching", async () => {
    const response = await app().request("/api/studio/ports");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = StudioPortsResponseSchema.parse(await response.json());
    expect(body.ports).toEqual([{ port: 5173, label: "vite", url: "http://localhost:5173" }]);
  });

  it("refuses anyone else, and is unavailable with the flag off", async () => {
    expect((await app({ principal: null }).request("/api/studio/ports")).status).toBe(401);
    expect((await app({ principal: { userId: "someone", source: "configured" } }).request("/api/studio/ports")).status).toBe(403);
    expect((await app({ flag: false }).request("/api/studio/ports")).status).toBe(503);
  });

  it("hides the reason when listing fails", async () => {
    const response = await app({ list: async () => { throw new Error("EACCES: /proc/123/fd"); } }).request("/api/studio/ports");
    expect(response.status).toBe(503);
    expect(await response.text()).not.toMatch(/EACCES|proc/);
  });
});

// Figma 17.3 ("vite · kiki dev server"): a port names the project it runs in, when its folder is a registered project.
describe("listLinuxListeningPorts with projects", () => {
  it("adds the project name when the process runs inside a registered project, and stays within 40 characters", async () => {
    const proc = fakeProc();
    const cwds: Record<string, string> = { "100": "/home/u/projects/kiki/repo/web", "101": "/home/u/elsewhere", "104": "/home/u/projects/a-very-long-project-name-that-keeps-going/repo" };
    const withCwd = { ...proc, cwd: async (pid: string) => cwds[pid] ?? "" };
    const projects = [
      { name: "kiki", path: "/home/u/projects/kiki/repo" },
      { name: "a-very-long-project-name-that-keeps-going", path: "/home/u/projects/a-very-long-project-name-that-keeps-going/repo" },
    ];
    const ports = await listLinuxListeningPorts({ proc: withCwd, uid: 1000, selfPid: 103, projects });
    const byPort = Object.fromEntries(ports.map((port) => [port.port, port.label]));
    expect(byPort[5173]).toBe("vite · kiki");
    expect(Object.values(byPort)).toContain("next");
    expect(byPort[6667]!.startsWith("python http.server · a-very")).toBe(true);
    expect(ports.every((port) => port.label.length <= 40)).toBe(true);
  });

  // Fault: a sibling folder that merely starts with the project's path ("kiki-old") is named as that project.
  it("matches a project folder exactly or as a parent, never by prefix alone", async () => {
    const proc = { ...fakeProc(), cwd: async (pid: string) => (pid === "100" ? "/home/u/projects/kiki/repo-old" : "") };
    const ports = await listLinuxListeningPorts({ proc, uid: 1000, selfPid: 103, projects: [{ name: "kiki", path: "/home/u/projects/kiki/repo" }] });
    expect(ports.find((port) => port.port === 5173)!.label).toBe("vite");
  });
});
