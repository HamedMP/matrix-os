/**
 * The SSH add flow (Figma 3a.2-3a.5) as pure state plus the bridge it needs. The checks run where
 * the person's keys are: Electron main (`window.studioHost.ssh`). The renderer never holds a key or
 * a password beyond the request that uses it.
 */

export type SignIn = "agent" | "key" | "password";
export interface SshForm { name: string; host: string; user: string; port: string; signIn: SignIn; keyPath: string; password: string }

export interface SshTarget { name: string; host: string; user: string; port: number; signIn: SignIn; keyPath?: string; password?: string }

export type Reach = { ok: true; ms: number; hostKey: string; tofu: boolean } | { ok: false; address: string | null; timeoutS: number };
export type Auth = { ok: true; method: string; keyType: string } | { ok: false; tried: string };
export interface SystemFacts { os: string; arch: string; distro: string; freeBytes: number; tools: string[]; root: boolean }
export interface ProbeResult { reach: Reach; auth?: Auth; system?: SystemFacts }

export interface InstallProgress { pct: number; label: string; log: string[] }

export interface SshBridge {
  probe(target: SshTarget, signal: AbortSignal): Promise<ProbeResult>;
  install(target: SshTarget, onProgress: (progress: InstallProgress) => void, signal: AbortSignal): Promise<void>;
  configHosts(): Promise<Array<{ name: string; address: string }>>;
}

export type SshPhase =
  | { step: "connect"; error?: string }
  | { step: "checking" }
  | { step: "unreachable"; reach: Extract<Reach, { ok: false }> }
  | { step: "auth-failed"; reach: Extract<Reach, { ok: true }>; auth: Extract<Auth, { ok: false }> }
  | { step: "install"; result: ProbeResult & { reach: Extract<Reach, { ok: true }> }; progress: InstallProgress; done: boolean; failed?: string };

const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,252}[A-Za-z0-9])?$|^\[[0-9a-fA-F:]+\]$/;
const USER = /^[a-z_][a-z0-9_.-]{0,31}$/i;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;
const KEY = /^(?:~\/|\/)[A-Za-z0-9._/-]{1,512}$/;

/** Validates the 3a.2 form. Returns the target, or the first problem in short copy. */
export function parseForm(form: SshForm): { ok: true; target: SshTarget } | { ok: false; field: keyof SshForm; message: string } {
  const host = form.host.trim();
  const user = form.user.trim();
  const name = form.name.trim() || host.split(".")[0] || "";
  const port = Number(form.port.trim() || "22");
  if (!HOST.test(host)) return { ok: false, field: "host", message: "Enter a host name or address." };
  if (!USER.test(user)) return { ok: false, field: "user", message: "Enter a user name." };
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return { ok: false, field: "port", message: "Port is 1-65535." };
  if (!NAME.test(name)) return { ok: false, field: "name", message: "Letters, numbers, dot, dash." };
  if (form.signIn === "key" && !KEY.test(form.keyPath.trim())) return { ok: false, field: "keyPath", message: "Choose a key file (~/.ssh/...)." };
  if (form.signIn === "password" && (form.password.length === 0 || form.password.length > 1024)) return { ok: false, field: "password", message: "Enter the password." };
  return {
    ok: true,
    target: {
      name, host, user, port, signIn: form.signIn,
      ...(form.signIn === "key" ? { keyPath: form.keyPath.trim() } : {}),
      ...(form.signIn === "password" ? { password: form.password } : {}),
    },
  };
}

/** Where a probe result sends the flow. */
export function afterProbe(result: ProbeResult): SshPhase {
  if (!result.reach.ok) return { step: "unreachable", reach: result.reach };
  if (result.auth && !result.auth.ok) return { step: "auth-failed", reach: result.reach, auth: result.auth };
  return { step: "install", result: { ...result, reach: result.reach }, progress: { pct: 0, label: "Installing host agent", log: [] }, done: false };
}

/** "user@host:port" the way the person typed it, for titles and diagnostics. */
export function targetLabel(target: Pick<SshTarget, "user" | "host" | "port">): string {
  return `${target.user}@${target.host}${target.port === 22 ? "" : `:${target.port}`}`;
}

/** Plain-text diagnostics to copy: never the password, never a key. */
export function diagnostics(target: SshTarget, phase: SshPhase): string {
  const lines = [`target: ${targetLabel(target)}`, `sign-in: ${target.signIn}`, `step: ${phase.step}`];
  if (phase.step === "unreachable") lines.push(`resolved: ${phase.reach.address ?? "no address"}`, `timeout: ${phase.reach.timeoutS}s`);
  if (phase.step === "auth-failed") lines.push(`reached: ${phase.reach.ms} ms`, `tried: ${phase.auth.tried}`);
  return lines.join("\n");
}

/**
 * FIXTURE bridge (dev builds without the desktop SSH bridge): walks the Figma states so every button
 * is clickable. Hosts in 203.0.113.0/24 or named "*unreachable*" time out; user "nokey" fails auth.
 * Missing: `studioHost.ssh.{probe,install,configHosts}` in Electron main (studio-next has no SSH IPC yet).
 */
export const fixtureSshBridge: SshBridge = {
  async probe(target, signal) {
    await wait(700, signal);
    if (target.host.startsWith("203.0.113.") || target.host.includes("unreach")) return { reach: { ok: false, address: target.host.startsWith("203.") ? target.host : "10.0.0.12", timeoutS: 10 } };
    const reach: Reach = { ok: true, ms: 42, hostKey: "SHA256:Qm4…f2", tofu: true };
    if (target.user === "nokey") return { reach: { ...reach, ms: 38 }, auth: { ok: false, tried: "Tried 2 ed25519 keys · accepts publickey." } };
    return { reach, auth: { ok: true, method: target.signIn === "agent" ? "ssh-agent" : target.signIn === "key" ? "key file" : "password", keyType: "ed25519" }, system: { os: "Linux", arch: "x86_64", distro: "Ubuntu 24.04", freeBytes: 3.1e9, tools: ["zellij"], root: false } };
  },
  async install(_target, onProgress, signal) {
    const log = ["$ curl -fsSL …/host-agent.tar.gz | tar -xz -C ~/.matrix"];
    for (const pct of [12, 34, 62, 88, 100]) {
      await wait(500, signal);
      onProgress({ pct, label: pct < 100 ? "Installing Matrix host agent 0.1.33" : "Installed", log: [...log, `↓ ${(29.6 * pct / 100).toFixed(1)} MB / 29.6 MB`, ...(pct >= 62 ? ["verifying sha256 …"] : [])] });
    }
  },
  async configHosts() {
    return [];
  },
};

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); reject(new DOMException("aborted", "AbortError")); }, { once: true });
  });
}
