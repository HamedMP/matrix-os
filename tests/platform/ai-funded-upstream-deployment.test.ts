import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import YAML from "yaml";

type Step = { name?: string; run?: string };
type Job = { env: Record<string, string>; steps: Step[] };

const workflow = YAML.parse(readFileSync(".github/workflows/platform-cloud-run.yml", "utf8"));
const production = workflow.jobs.deploy as Job;
const preview = YAML.parse(readFileSync(".github/workflows/preview-platform.yml", "utf8"))
  .jobs.preview as Job;
const helper = readFileSync("scripts/ci/platform-funded-upstream-env.sh", "utf8");

function deployment(job: Job): string {
  const name = job === preview
    ? "Deploy zero-traffic tagged revision to preview service"
    : "Deploy tagged revision";
  const script = job.steps.find((step) => step.name === name)?.run;
  expect(script, name).toBeTypeOf("string");
  return script!;
}

function step(job: Job, name: string): string {
  const script = job.steps.find((candidate) => candidate.name === name)?.run;
  expect(script, name).toBeTypeOf("string");
  return script!;
}

const productionBedrockModelIds = [
  "bedrock/openai.gpt-oss-120b-1:0",
  "bedrock/nvidia.nemotron-super-3-120b",
  "bedrock/qwen.qwen3-next-80b-a3b",
  "bedrock/amazon.ergo-1.0",
  "bedrock/openai.gpt-oss-20b-1:0",
  "bedrock/moonshotai.kimi-k2.5",
  "bedrock/moonshotai.kimi-k3.1",
  "bedrock/deepseek.v3.2",
];

describe("funded upstream preference deployment", () => {
  it("passes the selected deploy environment to the configuration helper", () => {
    expect(workflow.on.push.paths).toContain("scripts/ci/platform-funded-upstream-env.sh");
    const script = deployment(production);
    expect(script).toContain('platform-funded-upstream-env.sh env-bindings "$DEPLOY_ENVIRONMENT"');
    expect(script).toContain('platform-funded-upstream-env.sh secret-bindings "$DEPLOY_ENVIRONMENT"');
  });

  it("keeps the Preview cohort opt-in", () => {
    expect(preview.env.AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED)
      .toBe("${{ vars.AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED || 'false' }}");
    expect(preview.env.AI_FUNDED_BEDROCK_MODEL_IDS)
      .toBe("${{ vars.AI_FUNDED_BEDROCK_MODEL_IDS }}");
    expect(preview.env.AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH)
      .toBe("${{ vars.AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH }}");

    const script = deployment(preview);
    expect(script).toContain("scripts/ci/platform-funded-upstream-env.sh env-bindings preview");
    expect(script).toContain("scripts/ci/platform-funded-upstream-env.sh secret-bindings preview");
  });

  it("keeps owner IDs and selection proofs in environment-specific Secret Manager bindings", () => {
    expect(helper).toContain('if [[ "$target" == "preview" ]]; then suffix="-preview"; fi');
    expect(helper).toContain("AI_FUNDED_UPSTREAM_PREFERENCE_OWNER_IDS=ai-funded-upstream-preference-owner-ids%s:latest");
    expect(helper).toContain("AI_FUNDED_UPSTREAM_SELECTION_SECRET=ai-funded-upstream-selection-secret%s:latest");
    expect(helper).not.toMatch(/display.?name|x-forwarded|caller.?header/i);
  });

  it("fails deployment unless candidate revisions contain the exact bounded contract", () => {
    expect(step(production, "Verify deployed provisioning contract")).toContain(
      'platform-funded-upstream-env.sh verify-revision "$DEPLOY_ENVIRONMENT"',
    );
    expect(step(production, "Verify production provisioning contract")).toContain(
      'platform-funded-upstream-env.sh verify-revision "$DEPLOY_ENVIRONMENT"',
    );
    expect(deployment(preview)).toContain(
      "platform-funded-upstream-env.sh verify-revision preview",
    );
  });

  it("preserves the approved production Bedrock catalog without GitHub activation variables", () => {
    const env = {
      PATH: process.env.PATH,
      MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED: "true",
      MATRIX_FUNDED_AI_RUNTIME_ENABLED: "true",
      POSTHOG_SERVER_FLAGS_ENABLED: "true",
    };
    const run = (mode: string, extra: Record<string, string> = {}, revision = "") =>
      spawnSync("bash", [
        "-c", 'printf "%s" "$REVISION_JSON" | scripts/ci/platform-funded-upstream-env.sh "$MODE" production',
      ], {
        encoding: "utf8", timeout: 5_000, env: { ...env, ...extra, MODE: mode, REVISION_JSON: revision },
      });
    const models = JSON.stringify(productionBedrockModelIds);
    const expected = `|AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED=true|AI_FUNDED_BEDROCK_MODEL_IDS=${models}`;

    expect(run("env-bindings").stdout).toBe(expected);
    expect(run("env-bindings", {
      AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED: "false",
      AI_FUNDED_BEDROCK_MODEL_IDS: '["stale-model"]',
    }).stdout).toBe(expected);
    expect(run("secret-bindings").stdout)
      .toBe(",AI_FUNDED_UPSTREAM_SELECTION_SECRET=ai-funded-upstream-selection-secret:latest");
    expect(run("env-bindings", { POSTHOG_SERVER_FLAGS_ENABLED: "false" }).status).not.toBe(0);
    expect(run("env-bindings", { MATRIX_FUNDED_AI_RUNTIME_ENABLED: "false" }).stdout).toBe(expected);

    const secret = (name: string, binding: string) => ({
      name, valueFrom: { secretKeyRef: { name: binding, key: "latest" } },
    });
    const candidate = (enabled: string, modelIds: string, runtime = "true") => JSON.stringify({ spec: { containers: [{ env: [
      { name: "MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED", value: "true" },
      { name: "MATRIX_FUNDED_AI_RUNTIME_ENABLED", value: runtime },
      { name: "AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED", value: enabled },
      { name: "AI_FUNDED_BEDROCK_MODEL_IDS", value: modelIds },
      secret("AI_FUNDED_UPSTREAM_SELECTION_SECRET", "ai-funded-upstream-selection-secret"),
      secret("POSTHOG_FEATURE_FLAGS_SECURE_API_KEY", "posthog-feature-flags-secure-api-key"),
      secret("POSTHOG_PROJECT_TOKEN", "posthog-project-token"),
    ] }] } });
    expect(run("verify-revision", {}, candidate("true", models)).status).toBe(0);
    expect(run("verify-revision", {}, candidate("false", models)).status).not.toBe(0);
    expect(run("verify-revision", {}, candidate("true", '["stale-model"]')).status).not.toBe(0);
    expect(run("verify-revision", {}, candidate("true", models, "false")).status).not.toBe(0);
    expect(run("verify-revision", {
      MATRIX_FUNDED_AI_RUNTIME_ENABLED: "false",
    }, candidate("true", models, "false")).status).toBe(0);
  });

  it("emits only bounded canonical configuration and separate Preview secret names", () => {
    const validThrough = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
    const environment = {
      PATH: process.env.PATH,
      POSTHOG_SERVER_FLAGS_ENABLED: "true",
      MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED: "true",
      AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED: "true",
      AI_FUNDED_BEDROCK_MODEL_IDS: '["claude-sonnet-5"]',
      AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH: validThrough,
    };
    const run = (mode: string, target: string, extra: Record<string, string> = {}) =>
      spawnSync("bash", ["scripts/ci/platform-funded-upstream-env.sh", mode, target], {
        encoding: "utf8", timeout: 5_000, env: { ...environment, ...extra },
      });

    const bindings = run("env-bindings", "preview");
    expect(bindings.status, bindings.stderr).toBe(0);
    expect(bindings.stdout.split("|")).toEqual([
      "",
      "AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED=true",
      'AI_FUNDED_BEDROCK_MODEL_IDS=["claude-sonnet-5"]',
      `AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH=${validThrough}`,
    ]);
    expect(production.env).not.toHaveProperty("AI_FUNDED_BEDROCK_DEFAULT_ENABLED");
    expect(preview.env).not.toHaveProperty("AI_FUNDED_BEDROCK_DEFAULT_ENABLED");
    const noCohort = { AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH: "" };
    const standalone = run("env-bindings", "staging", noCohort);
    expect(standalone.status, standalone.stderr).toBe(0);
    expect(standalone.stdout.split("|")).toEqual(bindings.stdout.split("|").slice(0, -1));
    expect(run("secret-bindings", "staging", noCohort).stdout)
      .toBe(",AI_FUNDED_UPSTREAM_SELECTION_SECRET=ai-funded-upstream-selection-secret:latest");
    expect(run("env-bindings", "staging", {
      AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH: "2020-01-01T00:00:00.000Z",
    }).status).toBe(0);
    const previewSecrets = run("secret-bindings", "preview").stdout.split(",");
    expect(previewSecrets).toEqual([
      "",
      "AI_FUNDED_UPSTREAM_PREFERENCE_OWNER_IDS=ai-funded-upstream-preference-owner-ids-preview:latest",
      "AI_FUNDED_UPSTREAM_SELECTION_SECRET=ai-funded-upstream-selection-secret-preview:latest",
      "POSTHOG_FEATURE_FLAGS_SECURE_API_KEY=posthog-feature-flags-secure-api-key-preview:latest",
      "POSTHOG_PROJECT_TOKEN=posthog-project-token-preview:latest",
    ]);
    expect(run("secret-bindings", "staging").stdout).toContain(
      "AI_FUNDED_UPSTREAM_SELECTION_SECRET=ai-funded-upstream-selection-secret:latest",
    );
    expect(run("env-bindings", "staging", { POSTHOG_SERVER_FLAGS_ENABLED: "false" }).status).not.toBe(0);

    expect(run("env-bindings", "preview", { AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED: "false" }).stdout)
      .toBe("|AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED=false");
    expect(run("secret-bindings", "preview", { AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED: "false" }).stdout)
      .toBe("");

    const env = [
      { name: "AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED", value: "true" },
      { name: "AI_FUNDED_BEDROCK_MODEL_IDS", value: '["claude-sonnet-5"]' },
      { name: "AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH", value: validThrough },
      { name: "AI_FUNDED_UPSTREAM_PREFERENCE_OWNER_IDS", valueFrom: { secretKeyRef: { name: "ai-funded-upstream-preference-owner-ids-preview", key: "latest" } } },
      { name: "AI_FUNDED_UPSTREAM_SELECTION_SECRET", valueFrom: { secretKeyRef: { name: "ai-funded-upstream-selection-secret-preview", key: "latest" } } },
      { name: "POSTHOG_FEATURE_FLAGS_SECURE_API_KEY", valueFrom: { secretKeyRef: { name: "posthog-feature-flags-secure-api-key-preview", key: "latest" } } },
      { name: "POSTHOG_PROJECT_TOKEN", valueFrom: { secretKeyRef: { name: "posthog-project-token-preview", key: "latest" } } },
    ];
    const revision = (bindings = env) => JSON.stringify({ spec: { containers: [{ env: bindings }] } });
    const enabledRevision = revision();
    const verify = (target: string, revision: string, extra: NodeJS.ProcessEnv = {}) => spawnSync(
      "bash",
      ["-c", 'printf "%s" "$REVISION_JSON" | scripts/ci/platform-funded-upstream-env.sh verify-revision "$TARGET"'],
      {
        encoding: "utf8",
        timeout: 5_000,
        env: { ...environment, ...extra, REVISION_JSON: revision, TARGET: target },
      },
    );
    const verified = verify("preview", enabledRevision);
    expect(verified.status, verified.stderr).toBe(0);
    const withoutCohort = revision(env.filter(({ name }) => name !== "AI_FUNDED_UPSTREAM_PREFERENCE_OWNER_IDS"
      && name !== "AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH"));
    expect(verify("preview", withoutCohort, noCohort).status).toBe(0);
    expect(verify("preview", enabledRevision, noCohort).status).not.toBe(0);
    const stagingRevision = enabledRevision.replaceAll('-preview"', '"');
    expect(verify("staging", stagingRevision).status).toBe(0);
    expect(verify("preview", enabledRevision.replace("POSTHOG_PROJECT_TOKEN", "UNRELATED_TOKEN")).status).not.toBe(0);
    expect(verify("preview", enabledRevision.replace(
      "posthog-feature-flags-secure-api-key-preview", "posthog-feature-flags-secure-api-key",
    )).status).not.toBe(0);

    const wrongSecret = enabledRevision.replace(
      "ai-funded-upstream-selection-secret-preview",
      "ai-funded-upstream-selection-secret",
    );
    expect(verify("preview", wrongSecret).status).not.toBe(0);

    const disabledEnvironment = { ...environment, AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED: "false" };
    const disabledRevision = JSON.stringify({ spec: { containers: [{ env: [
      { name: "AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED", value: "false" },
    ] }] } });
    expect(verify("staging", disabledRevision, disabledEnvironment).status).toBe(0);
    expect(verify("staging", enabledRevision, disabledEnvironment).status).not.toBe(0);
  });

  it.each([
    ["invalid flag", { AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED: "yes" }],
    ["disabled control plane", { MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED: "false" }],
    ["empty models", { AI_FUNDED_BEDROCK_MODEL_IDS: "[]" }],
    ["duplicate models", { AI_FUNDED_BEDROCK_MODEL_IDS: '["claude-sonnet-5","claude-sonnet-5"]' }],
    ["delimiter injection", { AI_FUNDED_BEDROCK_MODEL_IDS: '["claude|sonnet"]' }],
    ["invalid UTC date", { AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH: "2026-02-31T00:00:00.000Z" }],
    ["oversized window", { AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH: new Date(Date.now() + 31 * 24 * 60 * 60_000).toISOString() }],
  ])("rejects %s before deployment", (_name, extra) => {
    const result = spawnSync("bash", ["scripts/ci/platform-funded-upstream-env.sh", "env-bindings", "preview"], {
      encoding: "utf8", timeout: 5_000, env: {
        PATH: process.env.PATH,
        MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED: "true",
        AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED: "true",
        AI_FUNDED_BEDROCK_MODEL_IDS: '["claude-sonnet-5"]',
        AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
        ...extra,
      },
    });
    expect(result.status).not.toBe(0);
  });
});
