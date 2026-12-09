// Pure parsers for the SSH add flow. No I/O here, so every rule is unit-tested.

const MAX_CONFIG_HOSTS = 200;
const HOST_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** `Host` entries from an ssh_config text, skipping patterns; address is `user@hostname` when set. */
export function parseSshConfigHosts(text: string): Array<{ name: string; address: string }> {
  const hosts: Array<{ name: string; address: string }> = [];
  let current: Array<{ name: string; hostName?: string; user?: string; port?: string }> = [];
  const flush = () => {
    for (const entry of current) {
      if (hosts.length >= MAX_CONFIG_HOSTS || hosts.some((host) => host.name === entry.name)) continue;
      const host = entry.hostName ?? entry.name;
      const address = `${entry.user ? `${entry.user}@` : ""}${host}${entry.port && entry.port !== "22" ? ` -p ${entry.port}` : ""}`;
      hosts.push({ name: entry.name, address });
    }
    current = [];
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const match = /^(\S+)\s*(?:=\s*|\s+)(.+)$/.exec(line);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const value = match[2]!.trim();
    if (key === "host" || key === "match") {
      flush();
      if (key === "host") {
        current = value.split(/\s+/).filter((token) => HOST_TOKEN.test(token)).map((name) => ({ name }));
      }
      continue;
    }
    const token = value.split(/\s+/)[0] ?? "";
    for (const entry of current) {
      if (key === "hostname" && HOST_TOKEN.test(token)) entry.hostName ??= token;
      if (key === "user" && /^[a-z_][a-z0-9_.-]{0,31}$/i.test(token)) entry.user ??= token;
      if (key === "port" && /^\d{1,5}$/.test(token)) entry.port ??= token;
    }
  }
  flush();
  return hosts;
}

/** The SHA256 fingerprint `ssh-keygen -lf` prints, preferring ED25519. */
export function pickFingerprint(keygenOutput: string): { fingerprint: string; type: string } | null {
  const keys = keygenOutput.split(/\r?\n/).map((line) => /^\d+\s+(SHA256:[A-Za-z0-9+/=]+)\s.*\((\w+)\)\s*$/.exec(line.trim()))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({ fingerprint: match[1]!, type: match[2]!.toLowerCase() }));
  return keys.find((key) => key.type === "ed25519") ?? keys[0] ?? null;
}

/** Keyscan lines worth keeping: `host keytype base64`, no comments. */
export function keyscanLines(output: string): string[] {
  return output.split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && /^\S+\s+(?:ssh-|ecdsa-|sk-)\S+\s+[A-Za-z0-9+/=]+$/.test(line))
    .slice(0, 16);
}

/** The known_hosts name ssh uses for a host and port. */
export function knownHostsName(host: string, port: number): string {
  return port === 22 ? host : `[${host}]:${port}`;
}

/** The remote facts script's `key=value` lines. */
export function parseSystemFacts(output: string): { os: string; arch: string; distro: string; freeBytes: number; tools: string[]; root: boolean } {
  const facts = new Map<string, string>();
  const tools: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^(os|arch|distro|free|uid|tool)=(.{0,80})$/.exec(line.trim());
    if (!match) continue;
    if (match[1] === "tool") { if (/^[a-z0-9-]{1,32}$/.test(match[2]!) && tools.length < 16) tools.push(match[2]!); }
    else if (!facts.has(match[1]!)) facts.set(match[1]!, match[2]!.replace(/[\u0000-\u001f\u007f]/g, ""));
  }
  const freeKb = Number(facts.get("free"));
  return {
    os: (facts.get("os") ?? "").slice(0, 32),
    arch: (facts.get("arch") ?? "").slice(0, 32),
    distro: (facts.get("distro") ?? facts.get("os") ?? "").slice(0, 64),
    freeBytes: Number.isFinite(freeKb) && freeKb >= 0 ? Math.round(freeKb * 1024) : 0,
    tools,
    root: facts.get("uid") === "0",
  };
}

/** A short, safe line for a failed sign-in, from ssh's stderr (never echoed raw). */
export function authFailureSummary(stderr: string, signIn: "agent" | "key" | "password", agentKeys: number): string {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(stderr)) {
    return "Host key changed since you last connected. Check ~/.ssh/known_hosts.";
  }
  const methods = /Permission denied \(([a-z0-9,-]{1,120})\)/i.exec(stderr)?.[1];
  const accepts = methods ? ` · accepts ${methods.split(",").slice(0, 4).join(", ")}.` : ".";
  if (signIn === "agent") return `Tried ${agentKeys} key${agentKeys === 1 ? "" : "s"} in ssh-agent${accepts}`;
  if (signIn === "key") return `The key file was refused${accepts}`;
  return `The password was refused${accepts}`;
}

/** herdr-core's machine name rules: lowercase, 1-32 chars of a-z 0-9 . _ - starting with a letter or digit. */
export function machineName(name: string): string | null {
  const cleaned = name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 32);
  return /^[a-z0-9][a-z0-9._-]{0,31}$/.test(cleaned) ? cleaned : null;
}

/** Expands a leading `~/` in a key path. */
export function expandHome(path: string, home: string): string {
  return path.startsWith("~/") ? `${home}/${path.slice(2)}` : path;
}

/** Script the probe runs remotely through `sh -s` (stdin), so no quoting reaches the remote shell. */
export const REMOTE_FACTS_SCRIPT = [
  'echo "os=$(uname -s)"',
  'echo "arch=$(uname -m)"',
  'if [ -r /etc/os-release ]; then . /etc/os-release; echo "distro=$PRETTY_NAME"; elif command -v sw_vers >/dev/null 2>&1; then echo "distro=macOS $(sw_vers -productVersion)"; fi',
  "echo \"free=$(df -Pk \"$HOME\" 2>/dev/null | awk 'NR==2{print $4}')\"",
  'echo "uid=$(id -u)"',
  'for t in zellij tmux hc herdr-core git node docker; do command -v "$t" >/dev/null 2>&1 && echo "tool=$t"; done',
  "exit 0",
  "",
].join("\n");
