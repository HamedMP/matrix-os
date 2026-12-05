import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import YAML from "yaml";

/**
 * The `preview-vps` workflow on metal (spec 2712, ENG-629), run as real step
 * shell against fake platform endpoints. Faults detected: a preview that never
 * asks for metal, a collaboration or `preview-hetzner` preview sent to metal,
 * a fallback that hides real provisioning errors or moves an existing preview,
 * and host checks that still try a public IPv4 a metal VM does not have.
 */

type Step = { name?: string; run?: string; if?: string };
type Job = { steps: Step[]; outputs?: Record<string, string>; env?: Record<string, string> };
const workflow = YAML.parse(readFileSync(".github/workflows/preview-vps.yml", "utf8")) as { jobs: Record<string, Job> };

function stepRun(job: Job, name: string): string {
  const run = job.steps.find((step) => step.name === name)?.run;
  expect(typeof run, name).toBe("string");
  return run as string;
}

function executable(directory: string, name: string, body: string) {
  const path = join(directory, name);
  writeFileSync(path, `#!/usr/bin/env bash\n${body}`);
  chmodSync(path, 0o755);
}

const HANDLE = "pr-4600";
const MACHINE = "4f6b1a2c-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const OWNER = "user_previewowner";

describe("preview-vps substrate choice", () => {
  const decide = stepRun(workflow.jobs.gate!, "Decide action");

  function decideSubstrate(env: Record<string, string>) {
    const directory = mkdtempSync(join(tmpdir(), "preview-metal-gate-"));
    try {
      const output = join(directory, "output");
      writeFileSync(output, "");
      const result = spawnSync("bash", ["--noprofile", "--norc", "-euc", decide], { encoding: "utf8", timeout: 5_000, env: {
        PATH: process.env.PATH, GITHUB_OUTPUT: output, GITHUB_REPOSITORY: "HamedMP/matrix-os", GITHUB_REF: "refs/heads/main",
        PR_NUMBER: "4600", EVENT_NAME: "pull_request", EVENT_ACTION: "synchronize", EVENT_HEAD_SHA: "a".repeat(40),
        EVENT_HEAD_REF: "feature", EVENT_HEAD_REPO: "HamedMP/matrix-os", EVENT_AUTHOR: "octo-dev", HAS_LABEL: "true",
        HAS_BUNDLE_LABEL: "false", HAS_COLLABORATION_LABEL: "false", LABELED_NAME: "", REQUESTED_VERSION: "",
        VERIFY_INVENTORY: "false", TEARDOWN_PREVIEW: "false", ...env,
      } });
      return { status: result.status, stderr: result.stderr,
        outputs: Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").filter(Boolean).map((line) => line.split("=", 2))) };
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }

  it("keeps previews on Hetzner until the rollout sets PREVIEW_VPS_SUBSTRATE=metal (spec 2712 rollout)", () => {
    expect(workflow.jobs.gate!.outputs?.substrate).toBe("${{ steps.decide.outputs.substrate }}");
    expect(workflow.jobs.deploy!.env?.PREVIEW_SUBSTRATE).toBe("${{ needs.gate.outputs.substrate }}");
    // Unset: an older isolated-execution pin cannot handle metal, so metal stays off.
    expect(decideSubstrate({}).outputs).toMatchObject({ action: "deploy", substrate: "hetzner" });
    expect(decideSubstrate({ PREVIEW_VPS_SUBSTRATE: "metal" }).outputs).toMatchObject({ action: "deploy", substrate: "metal" });
  });

  it.each([
    ["the preview-hetzner label", { PREVIEW_VPS_SUBSTRATE: "metal", HAS_HETZNER_LABEL: "true" }],
    ["a collaboration preview", { PREVIEW_VPS_SUBSTRATE: "metal", HAS_COLLABORATION_LABEL: "true" }],
    ["the repository kill switch", { PREVIEW_VPS_SUBSTRATE: "hetzner" }],
  ])("keeps %s on Hetzner", (_label, env) => {
    expect(decideSubstrate(env).outputs.substrate).toBe("hetzner");
  });

  it("refuses an unknown repository substrate instead of guessing", () => {
    const result = decideSubstrate({ PREVIEW_VPS_SUBSTRATE: "container" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("PREVIEW_VPS_SUBSTRATE must be metal or hetzner");
  });
});

describe("preview-vps provisioning with Hetzner fallback", () => {
  const provision = stepRun(workflow.jobs.deploy!, "Provision or resume preview VPS");

  /**
   * Fake platform: `/vps/preview/provision` answers each request from PROVISION_ANSWERS
   * (`<code> <json>` per line, in order) and records every body it receives.
   */
  function runProvision(answers: string[], existing?: { status: string }, env: Record<string, string> = {}) {
    const directory = mkdtempSync(join(tmpdir(), "preview-metal-provision-"));
    try {
      const bodies = join(directory, "bodies");
      const githubEnv = join(directory, "github-env");
      writeFileSync(join(directory, "answers"), `${answers.join("\n")}\n`);
      const fleetBefore = { machines: existing ? [{ machineId: MACHINE, handle: HANDLE, runtimeSlot: HANDLE, deletedAt: null, clerkUserId: OWNER, ...existing }] : [] };
      const fleetAfter = { machines: [{ machineId: MACHINE, handle: HANDLE, runtimeSlot: HANDLE, deletedAt: null, status: "running", clerkUserId: OWNER }] };
      executable(directory, "curl", `out=""; write=""; data=""; url=""; max=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -w) write="$2"; shift 2 ;;
    --data-binary) data="$2"; shift 2 ;;
    --max-time) max="$2"; shift 2 ;;
    -H|-X|--retry|--retry-delay) shift 2 ;;
    http*) url="$1"; shift ;;
    *) shift ;;
  esac
done
case "$url" in
  */vps/fleet)
    if [ -f "$DIR/provisioned" ]; then body="$FLEET_AFTER";
    elif [ -f "$DIR/refused" ] && [ -n "$FLEET_AFTER_REFUSAL" ]; then body="$FLEET_AFTER_REFUSAL";
    else body="$FLEET_BEFORE"; fi; code=200 ;;
  */vps/preview/provision)
    printf '%s\\n' "$data" >> "$DIR/bodies"; printf '%s\\n' "$max" >> "$DIR/max-times"
    line="$(head -n1 "$DIR/answers")"; sed -i 1d "$DIR/answers"
    code="\${line%% *}"; body="\${line#* }"
    [ "$code" = "202" ] && : > "$DIR/provisioned"
    [ "$code" = "503" ] && : > "$DIR/refused" ;;
  *) exit 22 ;;
esac
if [ -n "$out" ]; then printf '%s' "$body" > "$out"; else printf '%s' "$body"; fi
if [ -n "$write" ]; then printf '%s' "$code"; fi
`);
      const script = provision.replaceAll("/tmp/provision.json", join(directory, "provision.json"));
      const result = spawnSync("bash", ["--noprofile", "--norc", "-euc", script], { encoding: "utf8", timeout: 10_000, env: {
        PATH: `${directory}:${process.env.PATH}`, PLATFORM_PUBLIC_URL: "https://platform.example.test", PLATFORM_SECRET: "synthetic",
        HANDLE, VERSION: "v2026.12.02-pr4600-1-1-aaaaaaa", PREVIEW_CLERK_USER_ID: OWNER, PREVIEW_CLERK_ACCESS_USER_IDS: "[]",
        PREVIEW_COLLABORATION: "false", PREVIEW_COLLABORATION_OWNER_USER_ID: "", PREVIEW_SUBSTRATE: "metal",
        GITHUB_ENV: githubEnv, DIR: directory, FLEET_AFTER_REFUSAL: "",
        FLEET_BEFORE: JSON.stringify(fleetBefore), FLEET_AFTER: JSON.stringify(fleetAfter), ...env,
      } });
      return {
        ...result,
        bodies: existsSync(bodies) ? readFileSync(bodies, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>) : [],
        githubEnv: existsSync(githubEnv) ? readFileSync(githubEnv, "utf8") : "",
        maxTimes: existsSync(join(directory, "max-times")) ? readFileSync(join(directory, "max-times"), "utf8").trim().split("\n").map(Number) : [],
      };
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }

  const accepted = (substrate: string) => `202 {"machineId":"${MACHINE}","status":"running","etaSeconds":0,"substrate":"${substrate}"}`;

  it("asks for metal and records where the preview runs", () => {
    const result = runProvision([accepted("metal")]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.bodies).toEqual([expect.objectContaining({ handle: HANDLE, substrate: "metal" })]);
    expect(result.githubEnv).toContain("PREVIEW_PROVISIONED_SUBSTRATE=metal");
  });

  it.each(["metal_capacity", "metal_unavailable"])("falls back once to Hetzner for a new preview on %s", (code) => {
    const result = runProvision([`503 {"error":"Metal full","code":"${code}"}`, accepted("hetzner")]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.bodies.map((body) => body.substrate)).toEqual(["metal", undefined]);
    expect(result.githubEnv).toContain("PREVIEW_PROVISIONED_SUBSTRATE=hetzner");
    expect(result.githubEnv).toContain("PREVIEW_SUBSTRATE_NOTE=metal full, fell back to Hetzner");
  });

  it("does not fall back on other errors, so real failures stay visible", () => {
    const result = runProvision(['503 {"error":"Provisioning failed"}', accepted("hetzner")]);

    expect(result.status).not.toBe(0);
    expect(result.bodies).toHaveLength(1);
  });

  it("does not move an existing preview to Hetzner when metal refuses it", () => {
    const result = runProvision(['503 {"error":"Metal full","code":"metal_unavailable"}', accepted("hetzner")], { status: "failed" });

    expect(result.status).not.toBe(0);
    expect(result.bodies).toHaveLength(1);
  });

  it("does not fall back when the refused metal build left a failed metal row, which would pull the retry back to metal", () => {
    const failedRow = { machines: [{ machineId: MACHINE, handle: HANDLE, runtimeSlot: HANDLE, deletedAt: null, clerkUserId: OWNER, status: "failed" }] };
    const result = runProvision(['503 {"error":"Metal full","code":"metal_unavailable"}', accepted("hetzner")], undefined,
      { FLEET_AFTER_REFUSAL: JSON.stringify(failedRow) });

    expect(result.status).not.toBe(0);
    expect(result.bodies).toHaveLength(1);
    expect(result.stderr).toContain("teardown_preview");
  });

  it("waits long enough for the platform to finish creating a metal VM (hostd create allows 120 s)", () => {
    const result = runProvision([accepted("metal")]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.maxTimes[0]).toBeGreaterThanOrEqual(150);
  });

  it("keeps an older platform's answer (no substrate field) on Hetzner", () => {
    const result = runProvision([`202 {"machineId":"${MACHINE}","status":"running","etaSeconds":0}`], undefined, { PREVIEW_SUBSTRATE: "hetzner" });

    expect(result.status, result.stderr).toBe(0);
    expect(result.githubEnv).toContain("PREVIEW_PROVISIONED_SUBSTRATE=hetzner");
  });
});

describe("preview-vps host checks on a metal preview", () => {
  const deployStep = stepRun(workflow.jobs.deploy!, "Deploy preview bundle to preview VPS");
  const helpers = deployStep.slice(deployStep.indexOf('runtime_substrate="'), deployStep.indexOf("collect_preview_diagnostics() {"));

  function sendCommand(substrate: string, answer: string) {
    const directory = mkdtempSync(join(tmpdir(), "preview-metal-relay-"));
    try {
      executable(directory, "curl", `args="$*"; out=""; data=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift 2 ;; --data-binary) data="$2"; shift 2 ;; *) shift ;; esac
done
printf '%s\\n' "$args" > "$DIR/args"; printf '%s' "$data" > "$DIR/data"; printf '%s' "$ANSWER" > "$out"
`);
      const script = `${helpers}\nruntime_machine_id="${MACHINE}"\nsend_runtime_command '{"command":["/usr/bin/true"],"timeoutMs":10000}' "$DIR/response"`;
      const result = spawnSync("bash", ["--noprofile", "--norc", "-euc", script], { encoding: "utf8", timeout: 5_000, env: {
        PATH: `${directory}:${process.env.PATH}`, PLATFORM_PUBLIC_URL: "https://platform.example.test", PLATFORM_SECRET: "synthetic",
        HANDLE, PREVIEW_PROVISIONED_SUBSTRATE: substrate, DIR: directory, ANSWER: answer, address: "203.0.113.10",
        runtime_token: "masked",
      } });
      return {
        status: result.status, stderr: result.stderr,
        args: existsSync(join(directory, "args")) ? readFileSync(join(directory, "args"), "utf8") : "",
        data: existsSync(join(directory, "data")) ? readFileSync(join(directory, "data"), "utf8") : "",
      };
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }

  const ok = JSON.stringify({ exitCode: 0, timedOut: false, truncated: false, signal: null, stdout: "" });

  it("runs bounded host commands through the platform relay with the exact preview identity", () => {
    const result = sendCommand("metal", ok);

    expect(result.status, result.stderr).toBe(0);
    expect(result.args).toContain("https://platform.example.test/vps/preview/runtime/terminal-run");
    expect(result.args).not.toContain("203.0.113.10");
    expect(JSON.parse(result.data)).toEqual({ handle: HANDLE, machineId: MACHINE, command: ["/usr/bin/true"], timeoutMs: 10000 });
  });

  it("fails a relayed command that did not exit cleanly", () => {
    expect(sendCommand("metal", JSON.stringify({ exitCode: 1, timedOut: false, truncated: false, signal: null })).status).not.toBe(0);
  });

  it("keeps Hetzner previews on their public IPv4, unchanged", () => {
    const result = sendCommand("hetzner", ok);

    expect(result.status, result.stderr).toBe(0);
    expect(result.args).toContain("--resolve app.matrix-os.com:443:203.0.113.10");
    expect(result.args).not.toContain("/vps/preview/runtime/terminal-run");
  });

  it("publishes the IPv4 route artifact only for Hetzner previews", () => {
    const upload = workflow.jobs.deploy!.steps.find((step) => step.name === "Publish exact-head preview runtime route");
    expect(upload?.if).toBe("env.PREVIEW_RUNTIME_SUBSTRATE != 'metal'");
  });
});

describe("Hetzner kill switch survives a platform rollback", () => {
  const provision = stepRun(workflow.jobs.deploy!, "Provision or resume preview VPS");

  function provisionBody(substrate: string) {
    const directory = mkdtempSync(join(tmpdir(), "preview-metal-rollback-"));
    try {
      writeFileSync(join(directory, "answers"), `202 {"machineId":"${MACHINE}","status":"running","etaSeconds":0}\n`);
      executable(directory, "curl", `out=""; write=""; data=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;; -w) write="$2"; shift 2 ;; --data-binary) data="$2"; shift 2 ;;
    -H|-X|--max-time|--retry|--retry-delay) shift 2 ;; http*) url="$1"; shift ;; *) shift ;;
  esac
done
case "$url" in
  */vps/fleet) if [ -f "$DIR/provisioned" ]; then body="$FLEET_AFTER"; else body='{"machines":[]}'; fi; code=200 ;;
  */vps/preview/provision) printf '%s' "$data" > "$DIR/body"; : > "$DIR/provisioned"
    body='{"machineId":"${MACHINE}","status":"running","etaSeconds":0}'; code=202 ;;
  *) exit 22 ;;
esac
if [ -n "$out" ]; then printf '%s' "$body" > "$out"; else printf '%s' "$body"; fi
if [ -n "$write" ]; then printf '%s' "$code"; fi
`);
      const fleetAfter = { machines: [{ machineId: MACHINE, handle: HANDLE, runtimeSlot: HANDLE, deletedAt: null, status: "running", clerkUserId: OWNER }] };
      const result = spawnSync("bash", ["--noprofile", "--norc", "-euc", provision.replaceAll("/tmp/provision.json", join(directory, "provision.json"))], {
        encoding: "utf8", timeout: 10_000, env: {
          PATH: `${directory}:${process.env.PATH}`, PLATFORM_PUBLIC_URL: "https://platform.example.test", PLATFORM_SECRET: "synthetic",
          HANDLE, VERSION: "v2026.12.04-pr4600-1-1-aaaaaaa", PREVIEW_CLERK_USER_ID: OWNER, PREVIEW_CLERK_ACCESS_USER_IDS: "[]",
          PREVIEW_COLLABORATION: "false", PREVIEW_COLLABORATION_OWNER_USER_ID: "", PREVIEW_SUBSTRATE: substrate,
          DIR: directory, FLEET_AFTER: JSON.stringify(fleetAfter),
        } });
      expect(result.status, result.stderr).toBe(0);
      return JSON.parse(readFileSync(join(directory, "body"), "utf8")) as Record<string, unknown>;
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }

  it("omits the substrate field for Hetzner, so a rolled-back platform's strict schema still accepts it", () => {
    expect(provisionBody("hetzner")).not.toHaveProperty("substrate");
    expect(provisionBody("metal")).toMatchObject({ substrate: "metal" });
  });
});

describe("production acceptance previews keep a public IPv4", () => {
  const decide = stepRun(workflow.jobs.gate!, "Decide action");

  it.each(["user-systemd-production-acceptance", "scope-runtime-production-acceptance"])(
    "gives a PR labelled %s a Hetzner preview from its first deploy", (label) => {
      const directory = mkdtempSync(join(tmpdir(), "preview-metal-acceptance-"));
      try {
        const output = join(directory, "output");
        writeFileSync(output, "");
        const result = spawnSync("bash", ["--noprofile", "--norc", "-euc", decide], { encoding: "utf8", timeout: 5_000, env: {
          PATH: process.env.PATH, GITHUB_OUTPUT: output, GITHUB_REPOSITORY: "HamedMP/matrix-os", GITHUB_REF: "refs/heads/main",
          PR_NUMBER: "4600", EVENT_NAME: "pull_request", EVENT_ACTION: "synchronize", EVENT_HEAD_SHA: "a".repeat(40),
          EVENT_HEAD_REF: "feature", EVENT_HEAD_REPO: "HamedMP/matrix-os", EVENT_AUTHOR: "octo-dev", HAS_LABEL: "true",
          HAS_BUNDLE_LABEL: "false", HAS_COLLABORATION_LABEL: "false", LABELED_NAME: "", REQUESTED_VERSION: "",
          VERIFY_INVENTORY: "false", TEARDOWN_PREVIEW: "false", PREVIEW_VPS_SUBSTRATE: "metal",
          PR_LABELS: JSON.stringify(["preview-vps", label]),
        } });
        expect(result.status, result.stderr).toBe(0);
        expect(readFileSync(output, "utf8")).toContain("substrate=hetzner");
      } finally { rmSync(directory, { recursive: true, force: true }); }
    });

  type Workflow = { jobs: Record<string, Job> };
  const scope = YAML.parse(readFileSync(".github/workflows/collaboration-scope-runtime-acceptance.yml", "utf8")) as Workflow;
  const terminal = YAML.parse(readFileSync(".github/workflows/user-systemd-terminal-production-acceptance.yml", "utf8")) as Workflow;

  function runWithMetalFleet(script: string, extraEnv: Record<string, string> = {}) {
    const directory = mkdtempSync(join(tmpdir(), "preview-metal-accept-run-"));
    try {
      const fleet = { machines: [{ machineId: MACHINE, handle: HANDLE, runtimeSlot: HANDLE, status: "running", healthy: true,
        deletedAt: null, substrate: "metal", publicIPv4: null, runtimeVersion: "v2026.12.04-pr4600-1-1-aaaaaaa" }] };
      executable(directory, "curl", `printf '%s' "$FLEET"\n`);
      executable(directory, "sleep", "exit 0\n");
      return spawnSync("bash", ["--noprofile", "--norc", "-euc", script], { encoding: "utf8", timeout: 10_000, env: {
        PATH: `${directory}:${process.env.PATH}`, PLATFORM_PUBLIC_URL: "https://platform.example.test", PLATFORM_SECRET: "synthetic",
        HANDLE, PR: "4600", HEAD_SHA: "a".repeat(40), GITHUB_OUTPUT: join(directory, "out"), FLEET: JSON.stringify(fleet), ...extraEnv,
      } });
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }

  it("fails the scope-runtime acceptance fast, with the fix, when its preview is on metal", () => {
    const result = runWithMetalFleet(stepRun(scope.jobs.prove!, "Resolve the exact disposable production preview"));

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("preview-hetzner");
  });

  it("fails the terminal acceptance with the fix, not an address error, when its preview is on metal", () => {
    const step = terminal.jobs.prove!.steps.find((candidate) => candidate.run?.includes("Refusing updater recovery"))!.run!;
    const fleetCheck = step.slice(step.indexOf('fleet="$(curl'), step.indexOf('echo "::add-mask::$address"'));
    const result = runWithMetalFleet(fleetCheck);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("preview-hetzner");
  });
});
