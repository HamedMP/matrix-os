import { Duplex } from "node:stream";

import type { SshTarget, TunnelState } from "@mos/contracts";

import type { CoreLink } from "../link/core-link.ts";
import { tunnelCommand } from "./remote.ts";
import { classify, spawnSsh, type SshOptions } from "./ssh.ts";

const delaysMs = [1000, 2000, 4000, 8000, 15_000, 30_000];
const offlineAfter = 6;
const offlineDelayMs = 60_000;

export class Tunnel {
  state: TunnelState = "connecting";
  problem: string | null = null;
  private failures = 0;
  private timer: NodeJS.Timeout | null = null;
  private child: ReturnType<typeof spawnSsh> | null = null;
  private stopped = false;
  private attempt = 0;

  constructor(
    private readonly host: SshTarget,
    private readonly ssh: () => SshOptions | null,
    private readonly link: CoreLink,
    private readonly changed: () => void,
  ) {}

  start() {
    this.stopped = false;
    this.open();
  }

  retry() {
    this.failures = 0;
    this.set("connecting", null);
    this.open();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.close();
  }

  onLinkStatus() {
    if (this.link.status.state === "ready") {
      this.failures = 0;
      this.set("online", null);
    } else if (this.link.status.state === "incompatible") {
      this.set("offline", "The matrix-core on this computer speaks a different version. Add it again to update.");
    }
  }

  lost() {
    if (this.stopped) return;
    this.close();
    this.failures++;
    const offline = this.failures >= offlineAfter;
    this.set(offline ? "offline" : "retrying", this.problem);
    if (this.timer) clearTimeout(this.timer);
    const delay = offline ? offlineDelayMs : (delaysMs[this.failures - 1] ?? offlineDelayMs);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.open();
    }, delay);
  }

  private set(state: TunnelState, problem: string | null) {
    if (this.state === state && this.problem === problem) return;
    this.state = state;
    this.problem = problem;
    this.changed();
  }

  private close() {
    const child = this.child;
    this.child = null;
    this.link.disconnect();
    if (child && child.exitCode === null) {
      child.stdin.end();
      child.kill("SIGTERM");
    }
  }

  private open() {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.close();
    const ssh = this.ssh();
    if (!ssh) {
      this.set("offline", "Matrix could not find ssh on this computer.");
      return;
    }
    const attempt = ++this.attempt;
    const child = spawnSsh(ssh, this.host, tunnelCommand);
    this.child = child;
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4096);
    });
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") console.error("computers: tunnel input failed", error.message);
    });
    child.on("error", (error) => console.error("computers: tunnel did not start", error.message));
    child.on("close", (code) => {
      if (attempt !== this.attempt || this.child !== child) return;
      if (code !== 0 && stderr.trim()) this.problem = classify(stderr, code).detail;
      this.lost();
    });
    const stream = Duplex.from({ readable: child.stdout, writable: child.stdin });
    stream.on("error", (error) => console.error("computers: tunnel stream failed", error.message));
    this.link.connectStream(stream);
  }
}
