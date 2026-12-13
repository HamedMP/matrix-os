#!/usr/bin/env node
// QA-only egress watch for the fake Chat harness fixture (ENG-771, Figma 5.5 receipt #24e).
// qa-env runs it for the WHOLE fixture window: start it before the fakes are installed and stop it
// (SIGINT/SIGTERM) after they are uninstalled.
//
//   node scripts/qa/fake-harness/egress-watch.mjs --gateway-pid <QA Main gateway pid> --log <file> \
//     [--interval-ms 100] [--duration-ms <n>]
//
// Every interval it walks the gateway's process tree (the gateway and every descendant: the fakes,
// version/auth/model probes, systemd-run --scope launches, which exec in place and keep their
// parent) PLUS the gateway's background Chat jobs, which systemd runs as `matrix-chat-job-*.service`
// outside the gateway tree: any process whose command line names this runtime's
// $MATRIX_HOME/system/background-agents/ (the background runner's launch.json) and its descendants
// (the Codex app-server runner and the codex child). It maps their socket fds to the kernel's
// /proc/net/{tcp,tcp6,udp,udp6} tables and logs each socket whose remote address is not loopback
// (connecting, connected, or connected UDP).
// Exit: 0 when the window saw no non-loopback socket, 1 when it saw one, 3 when the gateway exited
// or was replaced mid-window (the window is incomplete), 4 when /proc became unreadable, 2 on usage errors.
// Limits: it polls, so a connection that opens and closes within one interval can be missed, and
// an unconnected UDP sendto has no remote address to see. A process that daemonizes out of the
// gateway tree is not followed. It reads only /proc; it sends nothing.
import { appendFileSync, readFileSync, readdirSync, readlinkSync, realpathSync } from "node:fs";

class UsageError extends Error {}

function options(argv) {
  const value = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const pid = Number(value("--gateway-pid"));
  const log = value("--log");
  const intervalMs = Number(value("--interval-ms") ?? 100);
  const durationMs = value("--duration-ms") === undefined ? undefined : Number(value("--duration-ms"));
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new UsageError("--gateway-pid is required");
  if (!log) throw new UsageError("--log is required");
  if (!Number.isFinite(intervalMs) || intervalMs < 20 || intervalMs > 10_000) throw new UsageError("--interval-ms must be 20..10000");
  if (durationMs !== undefined && (!Number.isFinite(durationMs) || durationMs < 1)) throw new UsageError("--duration-ms must be positive");
  return { pid, log, intervalMs, durationMs };
}

const gone = (error) => error instanceof Error && "code" in error && ["ENOENT", "ESRCH", "EACCES", "ENOTDIR"].includes(error.code);

/** [comm, ppid, starttime] from /proc/<pid>/stat, or null when the process is gone. */
function stat(pid) {
  let text;
  try {
    text = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch (error) {
    if (gone(error)) return null;
    throw error;
  }
  const close = text.lastIndexOf(")");
  const fields = text.slice(close + 2).split(" ");
  return { comm: text.slice(text.indexOf("(") + 1, close), ppid: Number(fields[1]), start: fields[19] };
}

function commandLine(pid) {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8");
  } catch (error) {
    if (gone(error)) return "";
    throw error;
  }
}

/** The gateway pid's MATRIX_HOME (names only are ever logged; this value is used to match, not printed). */
function gatewayHomes(pid) {
  let raw;
  try {
    raw = readFileSync(`/proc/${pid}/environ`, "utf8");
  } catch (error) {
    if (gone(error)) return [];
    throw error;
  }
  const entry = raw.split("\0").find((item) => item.startsWith("MATRIX_HOME="));
  if (!entry) return [];
  const home = entry.slice("MATRIX_HOME=".length).replace(/\/+$/, "");
  let real = home;
  try {
    real = realpathSync(home);
  } catch (error) {
    if (!gone(error)) throw error;
  }
  return [...new Set([home, real])].filter(Boolean).map((path) => `${path}/system/background-agents/`);
}

function processTree(root, backgroundMarkers) {
  const children = new Map();
  const roots = new Map([[root, { comm: stat(root)?.comm ?? "?", via: "gateway" }]]);
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const info = stat(entry);
    if (!info) continue;
    const list = children.get(info.ppid) ?? [];
    list.push({ pid: Number(entry), comm: info.comm });
    children.set(info.ppid, list);
    if (backgroundMarkers.length && Number(entry) !== root) {
      const command = commandLine(entry);
      if (backgroundMarkers.some((marker) => command.includes(marker))) roots.set(Number(entry), { comm: info.comm, via: "background-agent" });
    }
  }
  const tree = new Map(roots);
  const queue = [...roots.keys()];
  while (queue.length > 0) {
    const parent = queue.shift();
    for (const child of children.get(parent) ?? []) {
      if (tree.has(child.pid)) continue;
      tree.set(child.pid, { comm: child.comm, via: tree.get(parent).via });
      queue.push(child.pid);
    }
  }
  return tree;
}

function socketOwners(tree) {
  const owners = new Map();
  for (const [pid, { comm, via }] of tree) {
    let fds;
    try {
      fds = readdirSync(`/proc/${pid}/fd`);
    } catch (error) {
      if (gone(error)) continue;
      throw error;
    }
    for (const fd of fds) {
      let target;
      try {
        target = readlinkSync(`/proc/${pid}/fd/${fd}`);
      } catch (error) {
        if (gone(error)) continue;
        throw error;
      }
      const match = /^socket:\[(\d+)\]$/.exec(target);
      if (match && !owners.has(match[1])) owners.set(match[1], { pid, comm, via });
    }
  }
  return owners;
}

/** Kernel hex address -> { ip, port, loopback, unspecified }. */
function address(hex) {
  const [ipHex, portHex] = hex.split(":");
  const port = parseInt(portHex, 16);
  const bytes = [];
  for (let word = 0; word < ipHex.length; word += 8) {
    const chunk = ipHex.slice(word, word + 8);
    for (let index = 6; index >= 0; index -= 2) bytes.push(parseInt(chunk.slice(index, index + 2), 16));
  }
  const unspecified = bytes.every((byte) => byte === 0);
  if (bytes.length === 4) {
    return { ip: bytes.join("."), port, loopback: bytes[0] === 127, unspecified };
  }
  const mapped = bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  if (mapped) return { ip: bytes.slice(12).join("."), port, loopback: bytes[12] === 127, unspecified: false };
  const groups = [];
  for (let index = 0; index < 16; index += 2) groups.push(((bytes[index] << 8) | bytes[index + 1]).toString(16));
  const loopback = bytes.slice(0, 15).every((byte) => byte === 0) && bytes[15] === 1;
  return { ip: `[${groups.join(":")}]`, port, loopback, unspecified };
}

const TCP_STATES = { "01": "ESTABLISHED", "02": "SYN_SENT", "03": "SYN_RECV", "04": "FIN_WAIT1", "05": "FIN_WAIT2", "06": "TIME_WAIT",
  "07": "CLOSE", "08": "CLOSE_WAIT", "09": "LAST_ACK", "0A": "LISTEN", "0B": "CLOSING" };

function sockets(root) {
  const rows = [];
  for (const [file, proto] of [["tcp", "tcp"], ["tcp6", "tcp"], ["udp", "udp"], ["udp6", "udp"]]) {
    let text;
    try {
      text = readFileSync(`/proc/${root}/net/${file}`, "utf8");
    } catch (error) {
      if (gone(error)) continue;
      throw error;
    }
    for (const line of text.split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/);
      if (fields.length < 10) continue;
      rows.push({ proto, local: address(fields[1]), remote: address(fields[2]), state: fields[3], inode: fields[9] });
    }
  }
  return rows;
}

function main() {
  const config = options(process.argv.slice(2));
  const write = (event) => appendFileSync(config.log, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`, { mode: 0o600 });
  const root = stat(config.pid);
  if (!root) throw new UsageError(`process ${config.pid} does not exist`);
  const backgroundMarkers = gatewayHomes(config.pid);
  write({ event: "start", gatewayPid: config.pid, gatewayComm: root.comm, intervalMs: config.intervalMs, durationMs: config.durationMs ?? null,
    followsBackgroundJobs: backgroundMarkers.length > 0 });
  const seen = new Set();
  const socketsSeen = new Set();
  const pidsSeen = new Set();
  let egress = 0;
  let timer;

  const finish = (reason, code) => {
    clearInterval(timer);
    write({ event: "end", reason, egress, socketsSeen: socketsSeen.size, pidsSeen: pidsSeen.size });
    process.exit(code ?? (egress > 0 ? 1 : 0));
  };
  const tick = () => {
    const current = stat(config.pid);
    if (!current || current.start !== root.start) return finish("gateway_exited", 3);
    const tree = processTree(config.pid, backgroundMarkers);
    for (const pid of tree.keys()) pidsSeen.add(pid);
    const owners = socketOwners(tree);
    for (const row of sockets(config.pid)) {
      const owner = owners.get(row.inode);
      if (!owner || row.inode === "0") continue;
      socketsSeen.add(row.inode);
      if (row.remote.unspecified || row.remote.loopback || (row.proto === "tcp" && row.state === "0A")) continue;
      const key = `${row.proto}:${row.inode}:${row.remote.ip}:${row.remote.port}`;
      if (seen.has(key)) continue;
      seen.add(key);
      egress += 1;
      write({ event: "egress", pid: owner.pid, comm: owner.comm, via: owner.via, proto: row.proto, local: `${row.local.ip}:${row.local.port}`,
        remote: `${row.remote.ip}:${row.remote.port}`, state: row.proto === "tcp" ? TCP_STATES[row.state] ?? row.state : "connected" });
    }
  };
  const safeTick = () => {
    try {
      tick();
    } catch (error) {
      // A watch that cannot read /proc proves nothing: end the window as failed.
      write({ event: "error", error: error instanceof Error ? error.name : "Error", code: error?.code ?? null });
      finish("watch_failed", 4);
    }
  };
  safeTick();
  timer = setInterval(safeTick, config.intervalMs);
  if (config.durationMs !== undefined) setTimeout(() => finish("duration"), config.durationMs);
  process.on("SIGINT", () => finish("stopped"));
  process.on("SIGTERM", () => finish("stopped"));
}

try {
  main();
} catch (error) {
  process.stderr.write(`egress-watch: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(error instanceof UsageError ? 2 : 1);
}
