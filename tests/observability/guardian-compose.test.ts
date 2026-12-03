import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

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

  it("exposes only the three guardian POST routes through logs-edge", async () => {
    const caddy = await readFile("distro/observability/logs-edge/Caddyfile", "utf8");
    expect(caddy).toMatch(/path \/ingest\/pubsub \/ingest\/posthog/);
    expect(caddy).toContain("path_regexp ^/fleet/[^/]{1,200}/ack$");
    expect(caddy).toContain("reverse_proxy guardian:8790");
    expect(caddy).not.toContain("/healthz guardian");
    // The catch-all 404 must remain the last handler.
    expect(caddy.trimEnd()).toMatch(/handle \{\s*respond 404\s*\}\s*\}$/);
  });
});
