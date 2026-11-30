import { afterEach, describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

/**
 * The software factory's platform credentials live in GCP Secret Manager and
 * are bound into Cloud Run only when the `FACTORY_ENABLED` variable is true
 * (no GitHub repo secrets). A broken value must fail before deploy without
 * printing it, and a deployed revision must carry exactly these bindings.
 */
const root = process.cwd();
const script = join(root, "scripts/ci/platform-factory-env.sh");
const names = [
  "GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_WEBHOOK_SECRET",
  "LINEAR_CLIENT_ID", "LINEAR_CLIENT_SECRET", "LINEAR_WEBHOOK_SECRET", "LINEAR_TOKEN_ENCRYPTION_KEY",
];
const secretName = (name: string) => `factory-${name.toLowerCase().replaceAll("_", "-")}`;
const pinned = (name: string) => (name === "LINEAR_TOKEN_ENCRYPTION_KEY" ? "1" : "latest");
const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs1", format: "pem" }).toString();
const goodValues: Record<string, string> = {
  "factory-github-app-id": "123456",
  "factory-github-app-private-key": privateKey,
  "factory-github-webhook-secret": "test-github-webhook-secret-123",
  "factory-linear-client-id": "linearclient123",
  "factory-linear-client-secret": "test-linear-client-secret",
  "factory-linear-webhook-secret": "test-linear-webhook-secret",
  "factory-linear-token-encryption-key": Buffer.alloc(32, 7).toString("base64"),
};

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function run(mode: string, enabled = "false", env: unknown[] = [], extra: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), "matrix-factory-deploy-")); dirs.push(dir);
  writeFileSync(join(dir, "gcloud"), `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes('revisions')) process.stdout.write(process.env.MOCK_REVISION);
else if (args.includes('get-iam-policy')) process.stdout.write(process.env.MOCK_ACCESSOR);
else if (args.includes('access')) process.stdout.write(JSON.parse(process.env.MOCK_VALUES)[args[args.indexOf('--secret') + 1]] || '');
else process.stdout.write('ENABLED');
`);
  chmodSync(join(dir, "gcloud"), 0o700);
  return spawnSync("bash", [script, mode, "reviewed-revision"], {
    encoding: "utf8",
    env: {
      ...process.env, PATH: `${dir}:${process.env.PATH}`, FACTORY_ENABLED: enabled,
      FACTORY_LINEAR_TOKEN_ENCRYPTION_KEY_VERSION: "1", GCP_PROJECT_ID: "example", GCP_REGION: "example",
      MOCK_REVISION: JSON.stringify({ spec: { containers: [{ env }] } }),
      CLOUD_RUN_SERVICE_ACCOUNT: "runtime@example.com", MOCK_ACCESSOR: "serviceAccount:runtime@example.com",
      MOCK_VALUES: JSON.stringify(goodValues),
      ...extra,
    },
  });
}

describe("software factory deployment contract", () => {
  it("defaults off and accepts only an explicit true or false", () => {
    expect(run("secret-bindings").stdout).toBe("");
    expect(run("validate", "yes").status).not.toBe(0);
    expect(run("validate", "true").status).toBe(0);
    expect(run("validate", "false").status).toBe(0);
    expect(run("unknown-mode").status).not.toBe(0);
  });

  it("binds every credential from Secret Manager and pins the Linear token encryption key", () => {
    const result = run("secret-bindings", "true");
    expect(result.status, result.stderr).toBe(0);
    for (const name of names) expect(result.stdout).toContain(`,MATRIX_FACTORY_${name}=${secretName(name)}:${pinned(name)}`);
    expect(run("validate", "true", [], { FACTORY_LINEAR_TOKEN_ENCRYPTION_KEY_VERSION: "latest" }).status).not.toBe(0);
  });

  it("preflights credential values and runtime access without printing them", () => {
    expect(run("preflight-secrets", "false", [], { MOCK_VALUES: "{}" }).status).toBe(0);
    const good = run("preflight-secrets", "true");
    expect(good.status, good.stderr).toBe(0);
    expect(good.stdout + good.stderr).not.toContain("test-github-webhook-secret");
    expect(run("preflight-secrets", "true", [], { MOCK_ACCESSOR: "serviceAccount:other@example.com" }).status).not.toBe(0);
    for (const [secret, bad] of [
      ["factory-github-app-id", "private-not-a-number"],
      ["factory-github-app-private-key", "private-not-a-pem-key"],
      ["factory-github-webhook-secret", "private-short"],
      ["factory-linear-client-id", "private-bad id!"],
      ["factory-linear-token-encryption-key", "private-not-32-bytes"],
    ] as const) {
      const invalid = run("preflight-secrets", "true", [], { MOCK_VALUES: JSON.stringify({ ...goodValues, [secret]: bad }) });
      expect(invalid.status, secret).not.toBe(0);
      expect(invalid.stdout + invalid.stderr).not.toContain("private-");
    }
  });

  it("rejects partial, plaintext, or wrong bindings on a deployed revision", () => {
    const env = names.map((name) => ({
      name: `MATRIX_FACTORY_${name}`, valueFrom: { secretKeyRef: { name: secretName(name), key: pinned(name) } },
    }));
    expect(run("verify-revision", "true", env).status).toBe(0);
    expect(run("verify-revision", "true", env.slice(1)).status).not.toBe(0);
    expect(run("verify-revision", "true", [...env.slice(1), { name: "MATRIX_FACTORY_GITHUB_APP_ID", value: "123" }]).status).not.toBe(0);
    expect(run("verify-revision", "false", env).status).not.toBe(0);
    expect(run("verify-revision", "false").status).toBe(0);
  });

  it("is wired into the platform deploy like Slack, gated by a variable and not a secret", () => {
    const workflow = readFileSync(join(root, ".github/workflows/platform-cloud-run.yml"), "utf8");
    expect(workflow).toContain("FACTORY_ENABLED: ${{ vars.FACTORY_ENABLED || 'false' }}");
    expect(workflow).not.toMatch(/secrets\.(?:MATRIX_)?FACTORY_/);
    expect(workflow).toContain('- "scripts/ci/platform-factory-env.sh"');
    expect(workflow).toContain("scripts/ci/platform-factory-env.sh validate");
    expect(workflow).toContain("scripts/ci/platform-factory-env.sh preflight-secrets");
    expect(workflow).toContain('factory_secret_bindings="$(scripts/ci/platform-factory-env.sh secret-bindings)"');
    expect(workflow).toMatch(/--set-secrets "[^"]*\$\{factory_secret_bindings\}/);
    for (const revision of ["CANDIDATE_REVISION", "PRODUCTION_REVISION", "worker_revision"]) {
      expect(workflow).toContain(`scripts/ci/platform-factory-env.sh verify-revision "$${revision}"`);
    }
  });
});
