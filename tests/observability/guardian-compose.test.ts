import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { PUBSUB_BODY_LIMIT } from "../../packages/guardian/src/ingest/pubsub-route.js";
import { POSTHOG_BODY_LIMIT } from "../../packages/guardian/src/ingest/posthog-route.js";

// Fault detected: the Guardian or its database becoming reachable on a host
// port, SIGKILL before the 15 s triage drain (R19), or Agent SDK resume
// transcripts being lost on restart because HOME is not a volume.

interface Service {
  ports?: unknown[];
  stop_grace_period?: string;
  volumes?: string[];
  networks?: string[];
  env_file?: Array<string | { path: string }>;
  restart?: string;
  profiles?: string[];
  healthcheck?: { test: string | string[] };
  build?: { context: string; dockerfile: string };
  environment?: Record<string, string>;
}

async function compose() {
  const source = await readFile("distro/observability/docker-compose.observability.yml", "utf8");
  return parse(source) as {
    services: Record<string, Service>;
    volumes: Record<string, unknown>;
    networks: Record<string, { internal?: boolean }>;
  };
}

describe("guardian ops compose wiring", () => {
  it("keeps guardian and guardian-db behind the guardian profile so observability alone needs no Guardian env files", async () => {
    // Fault: the documented observability startup fails on a missing
    // guardian.env / guardian-db.env for operators who never set up Guardian.
    const { services } = await compose();
    for (const [name, service] of Object.entries(services)) {
      const usesGuardianEnv = JSON.stringify(service.env_file ?? []).includes("guardian");
      if (name.startsWith("guardian") || usesGuardianEnv) expect(service.profiles, name).toEqual(["guardian"]);
      else expect(service.profiles, name).toBeUndefined();
    }
    expect(Object.keys(services)).toEqual(expect.arrayContaining(["guardian", "guardian-db"]));
  });

  it("keeps guardian-db on an internal network with no published ports", async () => {
    const { services, networks } = await compose();
    const db = services["guardian-db"]!;
    expect(db.ports).toBeUndefined();
    expect(db.networks).toEqual(["guardian-internal"]);
    expect(networks["guardian-internal"]?.internal).toBe(true);
    expect(db.volumes?.some(v => v.startsWith("guardian-db-data:"))).toBe(true);
  });

  it("runs guardian without host ports, with a 20 s stop grace and a persistent HOME", async () => {
    const { services, volumes } = await compose();
    const guardian = services.guardian!;
    expect(guardian.ports).toBeUndefined();
    expect(guardian.stop_grace_period).toBe("20s");
    expect(guardian.restart).toBe("unless-stopped");
    expect(guardian.volumes).toContain("guardian-home:/home/guardian");
    expect(volumes).toHaveProperty("guardian-home");
    expect(guardian.env_file).toContainEqual(expect.objectContaining({ path: "/opt/matrix-observability/guardian.env" }));
    expect(guardian.environment?.LOKI_URL).toBe("http://loki:3100");
    expect(JSON.stringify(guardian.healthcheck?.test)).toContain("/healthz");
    expect(guardian.build?.dockerfile).toBe("packages/guardian/Dockerfile");
  });

  it("gives guardian Google credentials from an optional read-only host directory", async () => {
    // Fault: GCP_PROJECT_ID enables cloud_logs, but without Application Default
    // Credentials every Cloud Logging lookup fails. A short-syntax directory
    // mount keeps the profile startable when the operator provides no key.
    const { services } = await compose();
    const guardian = services.guardian!;
    expect(guardian.volumes).toContain("/opt/matrix-observability/guardian-gcp:/run/secrets/guardian-gcp:ro");
    expect(guardian.environment?.GOOGLE_APPLICATION_CREDENTIALS).toBe("/run/secrets/guardian-gcp/credentials.json");
  });

  it("exposes only the three guardian POST routes through logs-edge", async () => {
    const caddy = await readFile("distro/observability/logs-edge/Caddyfile", "utf8");
    expect(PUBSUB_BODY_LIMIT).toBe(256 * 1024);
    expect(POSTHOG_BODY_LIMIT).toBe(64 * 1024);
    // Edge caps must match the app's: 256 KiB for Pub/Sub envelopes, 64 KiB for PostHog.
    expect(caddy).toMatch(/@guardian_pubsub \{\s*method POST\s*path \/ingest\/pubsub\s*\}/);
    expect(caddy).toMatch(/@guardian_posthog \{\s*method POST\s*path \/ingest\/posthog\s*\}/);
    expect(caddy).toMatch(/handle @guardian_pubsub \{\s*request_body \{\s*max_size 256KiB/);
    expect(caddy).toMatch(/handle @guardian_posthog \{\s*request_body \{\s*max_size 64KiB/);
    expect(caddy).toContain("path_regexp ^/fleet/[^/]{1,200}/ack$");
    expect(caddy).toContain("reverse_proxy guardian:8790");
    expect(caddy).not.toContain("/healthz guardian");
    // The catch-all 404 must remain the last handler.
    expect(caddy.trimEnd()).toMatch(/handle \{\s*respond 404\s*\}\s*\}$/);
  });

  it("builds the image against every workspace manifest with an offline frozen install", async () => {
    // Fault: a --frozen-lockfile install that sees only some importers fails.
    const docker = await readFile("packages/guardian/Dockerfile", "utf8");
    const workspace = parse(await readFile("pnpm-workspace.yaml", "utf8")) as { packages: string[] };
    for (const glob of workspace.packages) expect(docker).toContain(`${glob}/package.json`);
    expect(docker).toMatch(/RUN pnpm fetch /);
    expect(docker).toMatch(/pnpm install --offline --frozen-lockfile[^\n]*\\\n[^\n]*\n\s*--filter '@matrix-os\/guardian\.\.\.'/);
    expect(docker).toMatch(/^USER guardian$/m);
  });

  it("gives pnpm fetch the root manifest and every patch file the lockfile references", async () => {
    // Fault: the lockfile pins patched packages; without their patch files
    // (and the root manifest that declares them) the frozen install fails.
    const docker = await readFile("packages/guardian/Dockerfile", "utf8");
    const root = JSON.parse(await readFile("package.json", "utf8")) as { pnpm?: { patchedDependencies?: Record<string, string> } };
    const patches = Object.values(root.pnpm?.patchedDependencies ?? {});
    expect(patches.length).toBeGreaterThan(0);
    const fetchAt = docker.indexOf("RUN pnpm fetch");
    const before = docker.slice(0, fetchAt);
    const deps = before.slice(before.indexOf("AS deps"));
    expect(deps).toMatch(/^COPY [^\n]*\bpackage\.json\b[^\n]*\.\/\s*$/m);
    const dirs = new Set(patches.map(path => path.split("/")[0]));
    for (const dir of dirs) expect(deps).toMatch(new RegExp(`^COPY ${dir} ${dir}\\s*$`, "m"));
  });

  it("ships the env template with automatic send off and the Pub/Sub push account pinned", async () => {
    // Fault: copying the template to production would start messaging users
    // before the Hamed-gated checklist, or accept any Google-signed push token.
    const env = await readFile("distro/observability/guardian.env.example", "utf8");
    expect(env).toMatch(/^GUARDIAN_AUTOSEND_PRE_VPS=0$/m);
    expect(env).toMatch(/^GUARDIAN_AUTOSEND_VPS=0$/m);
    expect(env).toMatch(/^PUBSUB_SERVICE_ACCOUNT_EMAIL=\S+@\S+$/m);
  });
});
