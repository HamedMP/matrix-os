// QA-only preflight for the fake Chat harness fixture (ENG-771, Figma 5.5 receipt #24e).
// qa-env runs it against the QA Main gateway BEFORE enabling the fixture; a non-zero exit means
// do not enable it. Run from a checkout with node_modules:
//
//   node --conditions=development --import tsx scripts/qa/fake-harness/preflight.mts --gateway-pid <pid>
//
// It reads the gateway's environment from /proc/<pid>/environ (variable NAMES are reported, values
// never), then resolves `claude` and `pi` with the gateway's OWN resolution code under that
// environment, never a reimplementation:
//   resolve.chat.claude     buildClaudeChatLaunch + claudeChatLaunchEnvironment + resolveClaudeNativeProtocol
//                           (the absolute command Chat probes and launches; the same PATH lookup as
//                           agent-launcher detection and the SDK model inventory, which spawn `claude`
//                           with buildAgentRuntimeEnvironment's PATH). Nothing is executed: the probe's
//                           spawn is replaced, only the resolved command is kept.
//   resolve.settings.claude resolveClaudeNativeExecutable (Provider V3 `claude auth status` metadata).
//   resolve.chat.pi         resolvePiCommand as the production Pi provider calls it (no command/env).
//   resolve.settings.pi     resolvePiCommand with buildPiChildEnvironment, as the Settings and Chat
//                           Pi model catalogs call it.
// Each must be the installed fake, whose files must match the installer's recorded sha256 and the
// reviewed source in this checkout. The gateway environment must name the QA Main runtime, carry
// no provider credential variable, and have funded AI and its control plane off.
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const QA_HANDLE = "studio-qa";
const INSTALL_DIRECTORY = "matrix-qa-fake-harness";
const HARNESSES = ["claude", "pi"] as const;
const CREDENTIAL_NAME = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|OPENAI_API_KEY|CODEX_[A-Z0-9_]*)$/;
const FUNDED_OFF = ["MATRIX_FUNDED_AI_ENABLED", "MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED"];
const SOURCE_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const GATEWAY_SOURCE = join(SOURCE_DIRECTORY, "../../../packages/gateway/src");

interface Check { id: string; ok: boolean; reason?: string; resolved?: string; names?: string[] }
interface Identity { prefix: string; homes: Array<{ path: string; slot: string }>; harnesses?: string[]; sha256?: Record<string, string> }

const errorCode = (error: unknown) => error instanceof Error && "code" in error ? String(error.code) : error instanceof Error ? error.name : "unknown";
const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

function realOrNull(path: string | undefined): string | null {
  if (!path) return null;
  try {
    return realpathSync(path);
  } catch (error: unknown) {
    if (["ENOENT", "ENOTDIR", "EACCES", "ELOOP"].includes(errorCode(error))) return null;
    throw error;
  }
}

function readGatewayEnvironment(pid: number): Map<string, string> {
  const raw = readFileSync(`/proc/${pid}/environ`);
  const env = new Map<string, string>();
  for (const entry of raw.toString("utf8").split("\0")) {
    const separator = entry.indexOf("=");
    if (separator > 0) env.set(entry.slice(0, separator), entry.slice(separator + 1));
  }
  return env;
}

function readIdentity(prefix: string | null): Identity | null {
  if (!prefix) return null;
  try {
    const value = JSON.parse(readFileSync(join(prefix, "lib", INSTALL_DIRECTORY, "qa-identity.json"), "utf8"));
    return value?.version === 1 && value.kind === INSTALL_DIRECTORY && value.handle === QA_HANDLE
      && typeof value.prefix === "string" && Array.isArray(value.homes) ? value : null;
  } catch (error: unknown) {
    if (error instanceof SyntaxError || errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

/** A probe child that never runs anything: resolveClaudeNativeProtocol keeps the resolved command. */
function noExecSpawn() {
  const child = Object.assign(new EventEmitter(), {
    stdin: null, stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => undefined,
  });
  setImmediate(() => { child.emit("exit", 0, null); child.emit("close"); });
  return child;
}

export async function runPreflight(pid: number): Promise<{ ok: boolean; checks: Check[] }> {
  const checks: Check[] = [];
  const env = readGatewayEnvironment(pid);
  const prefix = realOrNull(env.get("MATRIX_NODE_PREFIX"));
  const home = realOrNull(env.get("MATRIX_HOME"));
  const identity = readIdentity(prefix);

  // Gateway identity: the QA Main runtime the fakes were installed for.
  let identityReason: string | undefined;
  if (env.get("MATRIX_HANDLE") !== QA_HANDLE) identityReason = "handle_not_qa";
  else if (!identity) identityReason = "no_qa_fake_install_in_gateway_prefix";
  else if (identity.prefix !== prefix) identityReason = "prefix_mismatch";
  else if (!home || !identity.homes.some((entry) => entry.path === home && entry.slot === env.get("MATRIX_RUNTIME_SLOT"))) {
    identityReason = "home_or_slot_not_registered";
  } else {
    try {
      if (JSON.parse(readFileSync(join(home, "system", "handle.json"), "utf8")).handle !== QA_HANDLE) identityReason = "home_handle_not_qa";
    } catch (error: unknown) {
      identityReason = `home_handle_unreadable_${errorCode(error).toLowerCase()}`;
    }
  }
  checks.push({ id: "gateway.identity", ok: !identityReason, ...(identityReason ? { reason: identityReason } : {}) });

  const credentials = [...env.keys()].filter((name) => CREDENTIAL_NAME.test(name)).sort();
  checks.push({ id: "gateway.credentials", ok: credentials.length === 0, names: credentials,
    ...(credentials.length ? { reason: "provider_credential_variables_present" } : {}) });
  const fundedOn = FUNDED_OFF.filter((name) => env.get(name) !== "false");
  checks.push({ id: "gateway.funded_ai", ok: fundedOn.length === 0, names: fundedOn,
    ...(fundedOn.length ? { reason: "must_be_exactly_false" } : {}) });

  // Installed files: exactly what the installer recorded, and exactly the reviewed source here.
  const recorded = identity?.sha256 ?? {};
  const expectedFiles = [...HARNESSES.map((harness) => `bin/${harness}`),
    ...["qa-guard.mjs", "qa-receipt.mjs", "claude.mjs", "pi.mjs"].map((file) => `lib/${INSTALL_DIRECTORY}/${file}`)];
  const hashMismatch: string[] = [];
  const sourceMismatch: string[] = [];
  for (const relative of expectedFiles) {
    let installed: string | null = null;
    try {
      installed = prefix ? sha256(join(prefix, relative)) : null;
    } catch (error: unknown) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    if (!installed || recorded[relative] !== installed) hashMismatch.push(relative);
    if (relative.startsWith("lib/") && installed !== sha256(join(SOURCE_DIRECTORY, relative.split("/").at(-1)!))) {
      sourceMismatch.push(relative);
    }
  }
  checks.push({ id: "install.hashes", ok: hashMismatch.length === 0, names: hashMismatch,
    ...(hashMismatch.length ? { reason: "missing_or_changed_since_install" } : {}) });
  checks.push({ id: "install.reviewed_source", ok: sourceMismatch.length === 0, names: sourceMismatch,
    ...(sourceMismatch.length ? { reason: "differs_from_this_checkout" } : {}) });

  // Resolution through the gateway's own code, under the gateway's environment.
  for (const name of ["PATH", "MATRIX_NODE_PREFIX", "MATRIX_HOME"]) {
    const value = env.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  const { buildAgentRuntimeEnvironment } = await import(join(GATEWAY_SOURCE, "agent-launcher.ts"));
  const { buildClaudeChatLaunch, claudeChatLaunchEnvironment } = await import(join(GATEWAY_SOURCE, "chat/claude-chat-launch.ts"));
  const { resolveClaudeNativeProtocol } = await import(join(GATEWAY_SOURCE, "chat/claude-native-protocol.ts"));
  const { resolveClaudeNativeExecutable } = await import(join(GATEWAY_SOURCE, "ai-providers/claude-native-executable.ts"));
  const { buildPiChildEnvironment, resolvePiCommand } = await import(join(GATEWAY_SOURCE, "coding-agents/pi-process-environment.ts"));
  const runtimeHome = home ?? env.get("MATRIX_HOME") ?? "/nonexistent-matrix-home";

  const expectFake = (id: string, harness: "claude" | "pi", resolved: string, also?: string) => {
    const expected = identity ? join(identity.prefix, "bin", harness) : null;
    const reason = !expected ? "no_qa_fake_install"
      : realOrNull(resolved) !== expected ? "resolves_to_another_binary"
        : also !== undefined && realOrNull(also) !== expected ? "catalog_resolves_to_another_binary" : undefined;
    checks.push({ id, ok: !reason, resolved, ...(reason ? { reason } : {}) });
  };

  const launch = buildClaudeChatLaunch({
    input: { executionRoot: runtimeHome, selection: { instanceId: "claude_code_default", model: "claude-sonnet-5" }, interactionMode: "default" },
    homePath: runtimeHome, prompt: "preflight", permissionMode: "default", matrixCustomMcp: false, matrixCustomMcpScope: "chat_discovery",
  });
  const runEnv = claudeChatLaunchEnvironment(launch, buildAgentRuntimeEnvironment(runtimeHome));
  const protocol = await resolveClaudeNativeProtocol({ command: launch.command, cwd: launch.cwd, env: runEnv,
    signal: AbortSignal.timeout(10_000), spawnFn: noExecSpawn as never });
  expectFake("resolve.chat.claude", "claude", protocol.command);
  expectFake("resolve.settings.claude", "claude", resolveClaudeNativeExecutable(runtimeHome));
  expectFake("resolve.chat.pi", "pi", resolvePiCommand(undefined, undefined));
  expectFake("resolve.settings.pi", "pi", resolvePiCommand(undefined, buildPiChildEnvironment(buildAgentRuntimeEnvironment(runtimeHome))),
    resolvePiCommand(undefined, buildPiChildEnvironment({ HOME: runtimeHome })));
  if (identity && !HARNESSES.every((harness) => identity.harnesses?.includes(harness))) {
    checks.push({ id: "install.harnesses", ok: false, reason: "both_claude_and_pi_must_be_installed" });
  }
  return { ok: checks.every((check) => check.ok), checks };
}

if (process.argv[1] && realOrNull(process.argv[1]) === realOrNull(fileURLToPath(import.meta.url))) {
  const index = process.argv.indexOf("--gateway-pid");
  const pid = Number(index > 0 ? process.argv[index + 1] : NaN);
  if (!Number.isSafeInteger(pid) || pid <= 1) {
    process.stderr.write("usage: preflight.mts --gateway-pid <QA Main gateway pid>\n");
    process.exit(2);
  }
  try {
    const report = await runPreflight(pid);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.stderr.write(report.ok ? "preflight: OK, the fixture may be enabled\n"
      : `preflight: FAILED (${report.checks.filter((check) => !check.ok).map((check) => check.id).join(", ")}); do not enable the fixture\n`);
    process.exit(report.ok ? 0 : 1);
  } catch (error: unknown) {
    process.stderr.write(`preflight: FAILED (could not complete: ${errorCode(error)}); do not enable the fixture\n`);
    process.exit(1);
  }
}
