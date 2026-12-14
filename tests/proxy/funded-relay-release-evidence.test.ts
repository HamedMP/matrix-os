import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const sha = "a".repeat(40);
const digest = `sha256:${"b".repeat(64)}`;
const day = 86_400_000;
const checks = ["metering", "canary_metrics", "policy_health", "spend_fuse", "kill_switch",
  "auth_leakage", "surface_parity", "rollback", "review_gates", "public_docs"];

function fixture() {
  return {
    schemaVersion: 1, sourceSha: sha, stage: "preview",
    reviewedAt: new Date(Date.now() - day).toISOString(),
    validThrough: new Date(Date.now() + day).toISOString(),
    configuration: {
      projectId: "matrix-project", region: "europe-west3", relayService: "matrix-ai-relay",
      relayServiceAccount: "relay@matrix-project.iam.gserviceaccount.com",
      platformOrigin: "https://app.matrix-os.com",
      cloudflareGatewayUrl: "https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/matrix-funded-production/anthropic",
      secretVersions: { gatewayToken: "1", workersToken: "2", controlToken: "3", metadataSecret: "4" },
      pricing: Object.fromEntries((["SONNET", "GLM", "JEV"] as const).flatMap(model =>
        ["REVIEW_VERSION", "REVIEWED_AT", "VALID_THROUGH"].map(field =>
          [`MATRIX_${model === "JEV" ? "" : "FUNDED_"}${model}_PRICING_${field}`,
            field === "REVIEW_VERSION" ? { SONNET: "anthropic-2026-08-31-standard", GLM: "cloudflare-2026-09-10-glm-flash", JEV: "typesafe-jev-input-2026-09" }[model]
              : new Date(Date.now() + (field === "REVIEWED_AT" ? -day : day)).toISOString()]))),
    },
    checks: Object.fromEntries(checks.map(name => [name, { status: "passed", path: `${name}.json` }])),
  };
}

function workersReview() {
  return {
    MATRIX_FUNDED_WORKERS_PRICING_REVIEW_VERSION: "cloudflare-2026-10-15-workers-eight",
    MATRIX_FUNDED_WORKERS_PRICING_REVIEWED_AT: new Date(Date.now() - day).toISOString(),
    MATRIX_FUNDED_WORKERS_PRICING_VALID_THROUGH: new Date(Date.now() + day).toISOString(),
  };
}

function individualReview(model: string, version: string) {
  const prefix = `MATRIX_FUNDED_${model}_PRICING_`;
  return {
    [`${prefix}REVIEW_VERSION`]: version,
    [`${prefix}REVIEWED_AT`]: new Date(Date.now() - day).toISOString(),
    [`${prefix}VALID_THROUGH`]: new Date(Date.now() + day).toISOString(),
  };
}

const deepSeekReview = () => individualReview("DEEPSEEK_V41_FLASH", "cloudflare-2026-11-12-deepseek-v4.1-flash-1017");
const fullGlmReview = () => individualReview("GLM_FULL", "cloudflare-2026-10-15-glm-5.3");

function verify(receipt = fixture(), options: Record<string, unknown> = {}) {
  // Build real ZIP bytes, then exercise the same Python verifier used before cloud authentication.
  const result = spawnSync("python3", ["-c", `
import hashlib, importlib.util, io, json, os, pathlib, sys, tempfile, zipfile
spec = importlib.util.spec_from_file_location("gate", "scripts/verify-funded-relay-evidence.py")
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)
data = json.load(sys.stdin)
receipt = data["receipt"]
files = {check["path"]: b'{"evidence":"recorded elsewhere; fixture only"}' for check in receipt["checks"].values()}
for check in receipt["checks"].values():
    check["sha256"] = hashlib.sha256(files[check["path"]]).hexdigest()
raw = json.dumps(receipt).encode()
if data.get("duplicateJson"): raw = raw.replace(b'{', b'{"schemaVersion":1,', 1)
buffer = io.BytesIO()
with zipfile.ZipFile(buffer, "w") as archive:
    archive.writestr("receipt.json", raw)
    for path, body in files.items(): archive.writestr(path, b'x' * 131073 if data.get("oversized") else body)
    if data.get("duplicate"): archive.writestr("receipt.json", raw)
    if data.get("traversal"): archive.writestr("../outside.json", b'{}')
    if data.get("tamper"): archive.writestr("extra.json", b'{}')
run = {"head_sha": "${sha}", "head_branch": "main", "event": "workflow_dispatch", "conclusion": "success",
 "path": ".github/workflows/funded-ai-acceptance-evidence.yml", "repository": {"full_name": "HamedMP/matrix-os"},
 "head_repository": {"full_name": "HamedMP/matrix-os"}}
run.update(data.get("run", {}))
try:
    result = gate.verify_evidence(buffer.getvalue(), hashlib.sha256(raw).hexdigest(), "${sha}", run,
        "HamedMP/matrix-os", "production" if data.get("promotion") else "preview")
    if data.get("candidate"):
        gate.verify_candidate(result, data["candidate"])
    if data.get("exerciseConfiguration"):
        config = result["configuration"]
        with tempfile.TemporaryDirectory() as temp:
            output = pathlib.Path(temp, "env")
            os.environ.update({"DEPLOY_ENVIRONMENT": "production", "GITHUB_REF": "refs/heads/main",
                "GITHUB_ENV": str(output), "GITHUB_SHA": "${sha}",
                "MATRIX_FUNDED_AI_PRICING_REGISTRY_ENABLED": data.get("registryToggle", "")})
            os.environ.update({key: config[field] for field, key in gate.CONFIG_ENV.items()})
            os.environ.update(data.get("unreviewedEnv", {}))
            gate.load_evidence = lambda stage: result
            gate.configuration()
            print(output.read_text(), end="")
    if data.get("exercisePromotion"):
        config = result["configuration"]
        os.environ.update({"DEPLOY_ENVIRONMENT": "production", "GITHUB_REF": "refs/heads/main", "GITHUB_ENV": "/dev/null", "GITHUB_SHA": "${sha}"})
        os.environ.update({key: config[field] for field, key in gate.CONFIG_ENV.items()})
        if config.get("pricingRegistryEnabled"): os.environ["MATRIX_FUNDED_AI_PRICING_REGISTRY_ENABLED"] = "true"
        # A supplied emitted environment is the complete candidate input; never
        # mask missing or drifted workflow values with receipt fixture defaults.
        emitted = data["workflowEnvironment"] if "workflowEnvironment" in data else {
          **gate.FIXED_ENV,
          "PLATFORM_INTERNAL_URL": config["platformOrigin"], "CLOUDFLARE_AI_GATEWAY_URL": config["cloudflareGatewayUrl"],
          **config["pricing"]}
        entries = [{"name": key, "value": value} for key, value in emitted.items()]
        names = {"gatewayToken":"CLOUDFLARE_AI_GATEWAY_TOKEN", "workersToken":"CLOUDFLARE_WORKERS_AI_TOKEN",
          "controlToken":"AI_RELAY_CONTROL_TOKEN", "metadataSecret":"AI_RELAY_METADATA_SECRET"}
        entries += [{"name": names[key], "valueFrom": {"secretKeyRef": {"name": secret, "key": config["secretVersions"][key]}}}
          for key, (_, secret) in gate.SECRETS.items()]
        if data.get("bedrockCandidate"):
            entries += [
                {"name": "MATRIX_BEDROCK_AWS_ROLE_ARN", "valueFrom": {"secretKeyRef": {
                  "name": "matrix-bedrock-relay-aws-role-production", "key": "4"}}},
                {"name": "MATRIX_FUNDED_BEDROCK_ROUTES", "valueFrom": {"secretKeyRef": {
                  "name": "matrix-funded-bedrock-routes-production", "key": data.get("bedrockCandidateVersion", "7")}}},
            ]
        os.environ.update(data.get("unreviewedEnv", {}))
        revision = {"metadata": {"labels": {"matrix-source-sha": "${sha}"}, "annotations": {"autoscaling.knative.dev/maxScale": "3"}},
          "spec": {"serviceAccountName": config["relayServiceAccount"], "containerConcurrency": 32, "timeoutSeconds": 900,
            "containers": [{"image": result["candidate"]["image"], "env": entries, "resources": {"limits": {"cpu":"1000m", "memory":"512Mi"}}}]},
          "status": {"conditions": [{"type": "Ready", "status": "True"}]}}
        change = data.get("candidateChange")
        if change == "secret": entries[-1]["valueFrom"]["secretKeyRef"]["key"] = "999"
        if change == "source": revision["metadata"]["labels"]["matrix-source-sha"] = "c" * 40
        if change == "sourcePrefixCollision": revision["metadata"]["labels"]["matrix-source-sha"] = "${sha}"[:12] + "c" * 28
        if change == "account": revision["spec"]["serviceAccountName"] = "other@matrix-project.iam.gserviceaccount.com"
        if change == "pricing": entries[-5]["value"] = "different"
        if change == "duplicate": entries.append(entries[0])
        if change == "notReady": revision["status"]["conditions"][0]["status"] = "False"
        if change == "environment": os.environ["PLATFORM_INTERNAL_URL"] = "https://preview.example.test"
        if change == "unboundedRate": entries[2]["value"] = "99999"
        if change == "unreviewedEnv": entries.append({"name":"UNREVIEWED_SETTING", "value":"true"})
        if change == "extraWorkers": entries.append({"name":"MATRIX_FUNDED_WORKERS_PRICING_REVIEW_VERSION", "value":"cloudflare-2026-10-15-workers-eight"})
        if change == "missingWorkers": entries[:] = [entry for entry in entries if entry["name"] != "MATRIX_FUNDED_WORKERS_PRICING_VALID_THROUGH"]
        if change == "registry": os.environ["MATRIX_FUNDED_AI_PRICING_REGISTRY_ENABLED"] = "yes"
        if change == "maxInstances": revision["metadata"]["annotations"]["autoscaling.knative.dev/maxScale"] = "999"
        if change == "cloudConcurrency": revision["spec"]["containerConcurrency"] = 1000
        if change == "memory": revision["spec"]["containers"][0]["resources"]["limits"]["memory"] = "8Gi"
        if change == "entrypoint": container = revision["spec"]["containers"][0]; container["command"] = ["node"]; container["args"] = ["-e", "process.exit(0)"]
        if change == "mount": revision["spec"]["containers"][0]["volumeMounts"] = [{"name":"override", "mountPath":"/app"}]
        service = {"status": {"url":"https://matrix-ai-relay-abcdef-ey.a.run.app", "traffic": [
          {"tag":"candidate", "revisionName":"matrix-ai-relay-old", "percent":100,
           "url":"https://candidate---matrix-ai-relay-abcdef-ey.a.run.app"},
          {"tag":"relay-${sha.slice(0, 12)}", "revisionName":result["candidate"]["revision"],
           "url":"https://relay-${sha.slice(0, 12)}---matrix-ai-relay-abcdef-ey.a.run.app"}]}}
        if change == "tag": service["status"]["traffic"][1]["tag"] = "other"
        if change == "tagUrl": service["status"]["traffic"][1]["url"] = "https://candidate---matrix-ai-relay-abcdef-ey.a.run.app"
        if change == "revision": service["status"]["traffic"][1]["revisionName"] = "matrix-ai-relay-changed"
        gate.load_evidence = lambda stage: result
        gate.cloud_json = lambda kind, name: service if kind == "services" else revision
        gate.promotion()
    if data.get("redirect"):
        from urllib.error import HTTPError
        os.environ.update({"GITHUB_REPOSITORY": "HamedMP/matrix-os", "GH_TOKEN": "fixture-token"})
        def fake_fetch(url, limit, token=None, accept=None):
            if url.startswith("https://api.github.com/"):
                raise HTTPError(url, 302, "Redirect", {"Location": data["redirect"]}, None)
            assert token is None
            return b"archive"
        gate.fetch_bytes = fake_fetch
        assert gate.download_archive("/actions/artifacts/1/zip") == b"archive"
    print("accepted")
except (ValueError, KeyError, TypeError) as error:
    print(str(error), file=sys.stderr)
    sys.exit(1)
`], { cwd: root, input: JSON.stringify({ receipt, ...options }), encoding: "utf8", timeout: 10_000,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  expect(result.error).toBeUndefined();
  expect(result.stderr).not.toMatch(/Traceback|ModuleNotFoundError|AssertionError/);
  return result;
}

describe("reviewed funded Relay release evidence", () => {
  it("binds production prices from verified evidence without duplicate GitHub variables", () => {
    const receipt = fixture();
    Object.assign(receipt.configuration.pricing, deepSeekReview(), fullGlmReview());
    const result = verify(receipt, { exerciseConfiguration: true });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("WORKERS_TOKEN_VERSION=2\n");
    const binding = result.stdout.split("\n").find(line => line.startsWith("RELAY_PRICING_BINDINGS="));
    expect(binding?.split("|").slice(1).sort())
      .toEqual(Object.entries(receipt.configuration.pricing).map(([name, value]) => `${name}=${value}`).sort());

    const stale = verify(receipt, { exerciseConfiguration: true,
      unreviewedEnv: { MATRIX_FUNDED_WORKERS_PRICING_REVIEW_VERSION: "obsolete" } });
    expect(stale.status).toBe(0);
    expect(stale.stdout).toBe(result.stdout);
    expect(verify(receipt, { exerciseConfiguration: true, registryToggle: "true" }).status).toBe(1);
  });
  it.each(["|UNREVIEWED_SETTING=true", "\nCANDIDATE_TAG=unreviewed"])(
    "rejects a production pricing entry with a binding separator before export",
    suffix => {
      const receipt = fixture();
      Object.assign(receipt.configuration.pricing, fullGlmReview());
      receipt.configuration.pricing.MATRIX_FUNDED_GLM_FULL_PRICING_REVIEW_VERSION += suffix;
      const result = verify(receipt, { exerciseConfiguration: true });
      expect(result.status).toBe(1);
      expect(result.stdout).not.toContain("RELAY_PRICING_BINDINGS=");
    },
  );
  it("accepts only a hash-pinned exact-source reviewed metadata package", () => {
    expect(verify().status).toBe(0);
  });
  it.each([
    ["different source", (r: ReturnType<typeof fixture>) => { r.sourceSha = "c".repeat(40); }],
    ["missing GA gate", (r: ReturnType<typeof fixture>) => { delete r.checks.metering; }],
    ["failed gate", (r: ReturnType<typeof fixture>) => { r.checks.kill_switch!.status = "failed"; }],
    ["expired review", (r: ReturnType<typeof fixture>) => { r.validThrough = new Date(Date.now() - 1).toISOString(); }],
    ["overlong review", (r: ReturnType<typeof fixture>) => { r.validThrough = new Date(Date.now() + 8 * day).toISOString(); }],
    ["Preview Platform", (r: ReturnType<typeof fixture>) => { r.configuration.platformOrigin = "https://pr---matrix-platform-preview.run.app"; }],
    ["Preview upstream", (r: ReturnType<typeof fixture>) => { r.configuration.cloudflareGatewayUrl = r.configuration.cloudflareGatewayUrl.replace("production", "preview"); }],
    ["unpinned secret", (r: ReturnType<typeof fixture>) => { r.configuration.secretVersions.workersToken = "latest"; }],
  ])("rejects %s", (_name, mutate) => {
    const receipt = fixture(); mutate(receipt);
    expect(verify(receipt).status).toBe(1);
  });
  it.each([
    { duplicate: true }, { duplicateJson: true }, { traversal: true }, { tamper: true }, { oversized: true },
    { run: { conclusion: "failure" } }, { run: { head_branch: "feature" } },
    { run: { event: "pull_request" } }, { run: { head_sha: "c".repeat(40) } },
    { run: { head_repository: { full_name: "other/repo" } } },
    { run: { path: ".github/workflows/unreviewed.yml" } },
  ])("rejects untrusted artifact or run metadata: %j", options => {
    expect(verify(fixture(), options).status).toBe(1);
  });
  it("cannot promote Preview evidence or a changed candidate", () => {
    expect(verify(fixture(), { promotion: true }).status).toBe(1);
    const receipt = productionFixture();
    expect(verify(receipt, { promotion: true, candidate: { revision: "other", image: receipt.candidate.image } }).status).toBe(1);
  });
  it("accepts production evidence for the exact candidate and rejects an altered image", () => {
    const receipt = productionFixture();
    expect(verify(receipt, { promotion: true, candidate: receipt.candidate }).status).toBe(0);
    expect(verify(receipt, { promotion: true, candidate: { ...receipt.candidate, image: receipt.candidate.image.replace(digest, `sha256:${"c".repeat(64)}`) } }).status).toBe(1);
  });
  it("verifies actual candidate configuration before promotion", () => {
    expect(verify(productionFixture(), { promotion: true, exercisePromotion: true }).status).toBe(0);
  });
  it.each(["legacy", "workers", "registry"])("promotes the exact emitted environment for %s", mode => {
    const receipt = productionFixture();
    if (mode !== "registry") {
      Object.assign(receipt.configuration.pricing, deepSeekReview(), mode === "workers" ? workersReview() : fullGlmReview());
    }
    if (mode === "registry") {
      Object.assign(receipt.configuration, { pricingRegistryEnabled: true });
      for (const key of Object.keys(receipt.configuration.pricing)) {
        if (key.startsWith("MATRIX_FUNDED_")) delete receipt.configuration.pricing[key];
      }
      receipt.checks.pricing_registry = { status: "passed", path: "pricing_registry.json" };
      const incomplete = { ...receipt, checks: { ...receipt.checks } };
      delete incomplete.checks.pricing_registry;
      expect(verify(incomplete, { promotion: true }).status).toBe(1);
      const mixedPricing = structuredClone(receipt);
      Object.assign(mixedPricing.configuration.pricing, deepSeekReview());
      expect(verify(mixedPricing, { promotion: true }).status).toBe(1);
    }
    const workflow = readFileSync(join(root, ".github/workflows/ai-relay-cloud-run.yml"), "utf8");
    const block = workflow.split("- name: Deploy candidate revision")[1]!
      .split("- name: Smoke candidate relay")[0]!.split("run: |\n")[1]!;
    const script = block.split("\n").map(line => line.replace(/^          /, "")).join("\n");
    const config = receipt.configuration;
    const prepared = verify({ ...receipt, stage: "preview", candidate: undefined }, {
      exerciseConfiguration: true, registryToggle: mode === "registry" ? "true" : "",
    });
    expect(prepared.status).toBe(0);
    const verifiedEnv = Object.fromEntries(prepared.stdout.split("\n").flatMap(line => {
      const separator = line.indexOf("=");
      return separator < 0 ? [] : [[line.slice(0, separator), line.slice(separator + 1)]];
    }));
    const executeWorkflow = (bedrockCandidate: boolean) => spawnSync("bash", ["-c", `
gcloud() { for arg in "$@"; do printf '%s\\n' "$arg"; done; exit 0; }
${script}
`], { encoding: "utf8", timeout: 10_000, env: {
      ...process.env, ...verifiedEnv, GITHUB_SHA: sha, IMAGE_DIGEST: receipt.candidate.image,
      PRODUCTION_BEDROCK_CANDIDATE: String(bedrockCandidate),
      GCP_PROJECT_ID: config.projectId, GCP_REGION: config.region,
      AI_RELAY_CLOUD_RUN_SERVICE: config.relayService,
      AI_RELAY_CLOUD_RUN_SERVICE_ACCOUNT: config.relayServiceAccount,
      PLATFORM_INTERNAL_URL: config.platformOrigin,
      CLOUDFLARE_AI_GATEWAY_URL: config.cloudflareGatewayUrl,
    } });
    const result = executeWorkflow(false);
    if (mode === "legacy") {
      const isolated = executeWorkflow(true);
      expect(isolated.error).toBeUndefined();
      expect(isolated.status).toBe(0);
      const args = isolated.stdout.split("\n");
      expect(args).toContain("--no-traffic");
      expect(args).toContain("--tag");
      expect(args).not.toContain("--ingress");
      expect(args).not.toContain("--allow-unauthenticated");
    }
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    const values = result.stdout.split("\n").filter(line => line.startsWith("^|^"));
    expect(values).toHaveLength(1);
    const workflowEnvironment = Object.fromEntries(values[0]!.slice(3).split("|").map(entry => {
      const index = entry.indexOf("=");
      return [entry.slice(0, index), entry.slice(index + 1)];
    }));
    expect(workflowEnvironment.MATRIX_FUNDED_AI_BETAS).toContain("advisor-tool-2026-03-01");
    expect(workflowEnvironment.MATRIX_FUNDED_DEEPSEEK_V41_FLASH_PRICING_REVIEW_VERSION)
      .toBe(config.pricing.MATRIX_FUNDED_DEEPSEEK_V41_FLASH_PRICING_REVIEW_VERSION);
    expect(workflowEnvironment.MATRIX_FUNDED_AI_PRICING_REGISTRY_ENABLED)
      .toBe(mode === "registry" ? "true" : undefined);
    if (mode === "workers") {
      expect(workflowEnvironment.MATRIX_FUNDED_WORKERS_PRICING_REVIEW_VERSION)
        .toBe("cloudflare-2026-10-15-workers-eight");
    }
    expect(verify(receipt, { promotion: true, exercisePromotion: true, workflowEnvironment }).status).toBe(0);
    const changed = { ...workflowEnvironment, MATRIX_FUNDED_AI_BETAS: `${workflowEnvironment.MATRIX_FUNDED_AI_BETAS},unreviewed-beta` };
    expect(verify(receipt, { promotion: true, exercisePromotion: true, workflowEnvironment: changed }).status).toBe(1);
    for (const emitted of [
      { ...workflowEnvironment, PLATFORM_INTERNAL_URL: "https://wrong-platform.example.com" },
      { ...workflowEnvironment, MATRIX_FUNDED_SONNET_PRICING_REVIEW_VERSION: "unreviewed-pricing" },
      {},
    ]) {
      expect(verify(receipt, { promotion: true, exercisePromotion: true, workflowEnvironment: emitted }).status).toBe(1);
    }
  });
  it("requires DeepSeek to have its own exact review and rejects an overlapping GLM review", () => {
    const receipt = productionFixture();
    Object.assign(receipt.configuration.pricing, deepSeekReview(), fullGlmReview());
    expect(verify(receipt, { promotion: true, exercisePromotion: true }).status).toBe(0);

    const duplicate = structuredClone(receipt);
    Object.assign(duplicate.configuration.pricing, workersReview());
    expect(verify(duplicate, { promotion: true }).status).toBe(1);

    const partial = structuredClone(receipt);
    delete partial.configuration.pricing.MATRIX_FUNDED_DEEPSEEK_V41_FLASH_PRICING_VALID_THROUGH;
    expect(verify(partial, { promotion: true }).status).toBe(1);

    receipt.configuration.pricing.MATRIX_FUNDED_DEEPSEEK_V41_FLASH_PRICING_REVIEW_VERSION =
      "cloudflare-2026-10-15-workers-eight";
    expect(verify(receipt, { promotion: true }).status).toBe(1);
  });
  it("allows the corrected Gemma review alongside the historical bundle only at the new rate version", () => {
    const receipt = productionFixture();
    Object.assign(receipt.configuration.pricing, workersReview(), individualReview("GEMMA_4", "cloudflare-2026-11-30-gemma-4-26b"));
    expect(verify(receipt, { promotion: true, exercisePromotion: true }).status).toBe(0);
    Object.assign(receipt.configuration.pricing, individualReview("GEMMA_4", "cloudflare-2026-10-15-gemma-4-26b"));
    expect(verify(receipt, { promotion: true, exercisePromotion: true }).status).toBe(1);
  });
  it.each(["partial", "version", "expired", "future", "overlong"])("rejects an invalid Workers receipt review: %s", change => {
    const receipt = productionFixture();
    const pricing = receipt.configuration.pricing;
    Object.assign(pricing, workersReview());
    if (change === "partial") delete pricing.MATRIX_FUNDED_WORKERS_PRICING_REVIEWED_AT;
    if (change === "version") pricing.MATRIX_FUNDED_WORKERS_PRICING_REVIEW_VERSION = "unreviewed";
    if (change === "expired") pricing.MATRIX_FUNDED_WORKERS_PRICING_VALID_THROUGH = new Date(Date.now() - 1).toISOString();
    if (change === "future") pricing.MATRIX_FUNDED_WORKERS_PRICING_REVIEWED_AT = new Date(Date.now() + day).toISOString();
    if (change === "overlong") pricing.MATRIX_FUNDED_WORKERS_PRICING_VALID_THROUGH = new Date(Date.now() + 32 * day).toISOString();
    expect(verify(receipt, { promotion: true, exercisePromotion: true }).status).toBe(1);
  });
  it("rejects unreviewed, missing or changed Workers candidate settings", () => {
    const legacy = productionFixture();
    const reviewed = productionFixture();
    Object.assign(reviewed.configuration.pricing, workersReview());
    expect(verify(legacy, { promotion: true, exercisePromotion: true,
      candidateChange: "extraWorkers" }).stderr).toContain("Unreviewed candidate environment");
    expect(verify(reviewed, { promotion: true, exercisePromotion: true,
      candidateChange: "missingWorkers" }).stderr).toContain("Candidate runtime configuration mismatch");
    expect(verify(reviewed, { promotion: true, exercisePromotion: true,
      candidateChange: "pricing" }).status).toBe(1);
  });
  it.each(["secret", "source", "sourcePrefixCollision", "tag", "tagUrl", "revision", "account", "pricing", "duplicate", "notReady", "environment", "registry",
    "unboundedRate", "unreviewedEnv", "maxInstances", "cloudConcurrency", "memory", "entrypoint", "mount"])(
    "rejects drift in actual candidate %s", candidateChange => {
      expect(verify(productionFixture(), { promotion: true, exercisePromotion: true, candidateChange }).status).toBe(1);
    });
  it("binds both production Bedrock secret versions to the reviewed candidate", () => {
    const current = productionFixture();
    const receipt = {
      ...current,
      configuration: { ...current.configuration, bedrock: { awsRoleSecretVersion: "4", routesSecretVersion: "7" } },
      checks: { ...current.checks, bedrock_qualification: { status: "passed", path: "bedrock-qualification.json" } },
    };
    const unreviewedEnv = { MATRIX_BEDROCK_AWS_ROLE_SECRET_VERSION: "4", MATRIX_BEDROCK_ROUTES_SECRET_VERSION: "7" };
    const preview = { ...receipt, stage: "preview", candidate: undefined };
    const prepared = verify(preview, { exerciseConfiguration: true, unreviewedEnv });
    expect(prepared.stderr).toBe("");
    expect(prepared.status).toBe(0);
    expect(prepared.stdout).toContain(
      "RELAY_BEDROCK_SECRETS=,MATRIX_BEDROCK_AWS_ROLE_ARN=matrix-bedrock-relay-aws-role-production:4,MATRIX_FUNDED_BEDROCK_ROUTES=matrix-funded-bedrock-routes-production:7",
    );
    expect(verify(preview, {
      exerciseConfiguration: true, unreviewedEnv: { ...unreviewedEnv, MATRIX_BEDROCK_ROUTES_SECRET_VERSION: "8" },
    }).status).toBe(1);

    const promoted = { promotion: true, exercisePromotion: true, bedrockCandidate: true, unreviewedEnv };
    expect(verify(receipt, promoted).status).toBe(0);
    expect(verify(receipt, { ...promoted, bedrockCandidateVersion: "8" }).status).toBe(1);
    expect(verify(receipt, { ...promoted, bedrockCandidate: false }).status).toBe(1);
    expect(verify(current, promoted).status).toBe(1);
  });

  it("keeps production promotion separate from candidate rebuild and binds distinct upstream secrets", () => {
    const workflow = readFileSync(join(root, ".github/workflows/ai-relay-cloud-run.yml"), "utf8");
    expect(workflow).toContain("actions: read");
    expect(workflow).toContain(
      "vars.MATRIX_FUNDED_AI_RELAY_PRICING_REGISTRY_ENABLED || (inputs.environment == 'production' && 'true')",
    );
    expect(workflow).toContain("MATRIX_FUNDED_AI_ACCEPTANCE_RUN_ID");
    expect(workflow).toContain("scripts/verify-funded-relay-evidence.py configuration");
    expect(workflow).toContain("scripts/verify-funded-relay-evidence.py promotion");
    expect(workflow).toContain("scripts/verify-funded-relay-evidence.py deployment-preflight");
    expect(workflow).toContain("scripts/verify-funded-relay-evidence.py candidate-isolation");
    expect(workflow).toContain("inputs.environment != 'production' || !inputs.promote");
    expect(workflow).toContain("CLOUDFLARE_WORKERS_AI_TOKEN=${WORKERS_TOKEN_SECRET}:${WORKERS_TOKEN_VERSION}");
    expect(workflow).not.toContain("Production funded AI deployment remains blocked until preview metering is verified.");
  });
  it("requires an existing production baseline and verifies actual candidate isolation", () => {
    const result = spawnSync("python3", ["-c", `
import importlib.util, os, pathlib, tempfile
spec=importlib.util.spec_from_file_location('gate','scripts/verify-funded-relay-evidence.py')
gate=importlib.util.module_from_spec(spec);spec.loader.exec_module(gate)
temporary=tempfile.TemporaryDirectory();output=pathlib.Path(temporary.name,'env')
os.environ.update({'DEPLOY_ENVIRONMENT':'production','GITHUB_REF':'refs/heads/main','GITHUB_ENV':str(output),
 'AI_RELAY_CLOUD_RUN_SERVICE':'matrix-ai-relay','CANDIDATE_REVISION':'matrix-ai-relay-00002-abc',
 'IMAGE_DIGEST':'fixture@sha256:abc','GITHUB_SHA':'${sha}'})
gate.cloud_json=lambda kind,name: {'status':{}}
try: gate.deployment_preflight(); raise AssertionError('missing baseline accepted')
except ValueError: pass
baseline={'status':{'url':'https://matrix-ai-relay-abcdef-ey.a.run.app','latestReadyRevisionName':'matrix-ai-relay-00001-abc',
 'traffic':[{'revisionName':'matrix-ai-relay-00001-abc','percent':100}]}}
gate.cloud_json=lambda kind,name: baseline
gate.deployment_preflight()
os.environ.update(dict(line.split('=',1) for line in output.read_text().splitlines()))
service={'status':{'url':'https://matrix-ai-relay-abcdef-ey.a.run.app','latestReadyRevisionName':'matrix-ai-relay-00002-abc','traffic':[
 {'tag':'relay-${sha.slice(0, 12)}','url':'https://relay-${sha.slice(0, 12)}---matrix-ai-relay-abcdef-ey.a.run.app','revisionName':'matrix-ai-relay-00002-abc','percent':0},
 {'revisionName':'matrix-ai-relay-00001-abc','percent':100}]}}
revision={'metadata':{'labels':{'matrix-source-sha':'${sha}'}},'spec':{'containers':[{'image':'fixture@sha256:abc'}]},
 'status':{'conditions':[{'type':'Ready','status':'True'}]}}
gate.cloud_json=lambda kind,name: service if kind=='services' else revision
gate.candidate_isolation()
for target in ({'revisionName':'matrix-ai-relay-00002-abc','percent':100}, {'latestRevision':True,'percent':100}):
 service['status']['traffic'][1]=target
 try: gate.candidate_isolation(); raise AssertionError('default candidate traffic accepted')
 except ValueError: pass
print('passed')
`], { cwd: root, encoding: "utf8", timeout: 10_000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    expect(result.status, result.stderr).toBe(0);
  });
  it("prepares a production-only Bedrock candidate from the serving relay bindings", () => {
    const result = spawnSync("python3", ["-c", `
import copy, importlib.util, json, os, pathlib, tempfile
spec = importlib.util.spec_from_file_location('gate', 'scripts/verify-funded-relay-evidence.py')
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)
with tempfile.TemporaryDirectory() as temp:
 output = pathlib.Path(temp, 'env')
 config = json.loads('''${JSON.stringify(fixture().configuration)}''')
 os.environ.update({**{key: config[field] for field, key in gate.CONFIG_ENV.items()},
   'GITHUB_REF': 'refs/heads/main', 'GITHUB_SHA': '${sha}', 'GITHUB_ENV': str(output),
   'DEPLOY_ENVIRONMENT': 'production', 'PROMOTE': 'false', 'PRODUCTION_BEDROCK_CANDIDATE': 'true',
   'EXPECTED_SHA': '${sha}', 'MATRIX_BEDROCK_AWS_ROLE_SECRET_VERSION': '4', 'MATRIX_BEDROCK_ROUTES_SECRET_VERSION': '7'})
 entries = [{'name': key, 'value': value} for key, value in {
   **gate.FIXED_ENV, **config['pricing'], 'PLATFORM_INTERNAL_URL': config['platformOrigin'],
   'CLOUDFLARE_AI_GATEWAY_URL': config['cloudflareGatewayUrl']}.items()]
 names = ['CLOUDFLARE_AI_GATEWAY_TOKEN', 'CLOUDFLARE_WORKERS_AI_TOKEN', 'AI_RELAY_CONTROL_TOKEN', 'AI_RELAY_METADATA_SECRET']
 for name, (field, (_, secret)) in zip(names, gate.SECRETS.items()):
  entries.append({'name': name, 'valueFrom': {'secretKeyRef': {'name': secret, 'key': config['secretVersions'][field]}}})
 service = {'status': {'traffic': [{'revisionName': 'matrix-ai-relay-serving', 'percent': 100}]}}
 revision = {'metadata': {'name': 'matrix-ai-relay-serving'},
    'spec': {'serviceAccountName': config['relayServiceAccount'], 'containers': [{'env': entries}]}}
 def cloud_json(kind, name):
  assert name == ('matrix-ai-relay-serving' if kind == 'revisions' else config['relayService'])
  return service if kind == 'services' else revision
 gate.cloud_json = cloud_json
 def untouched_receipt(stage):
  raise AssertionError("candidate-only mode tried to load a receipt")
 gate.load_evidence = untouched_receipt
 gate.configuration()
 gate.production_bedrock_candidate_bindings()
 initial = output.read_text()
 assert 'CANDIDATE_TAG=relay-${sha.slice(0, 12)}' in initial
 assert 'WORKERS_TOKEN_VERSION=2' in initial
 assert 'MATRIX_FUNDED_BEDROCK_ROUTES=matrix-funded-bedrock-routes-production:7' in initial
 for name, value in config['pricing'].items():
  assert f'|{name}={value}' in initial
 for key, value in {'PROMOTE': 'true', 'EXPECTED_SHA': 'b'*40, 'GITHUB_REF': 'refs/heads/feature',
                     'DEPLOY_ENVIRONMENT': 'staging'}.items():
  previous, os.environ[key] = os.environ[key], value
  try: gate.configuration(); raise AssertionError('unsafe dispatch accepted')
  except ValueError: pass
  os.environ[key] = previous
 for change in ['unpinned-secret', 'duplicate', 'additional-env', 'changed-origin', 'split-traffic']:
  clean_entries, clean_traffic = copy.deepcopy(entries), copy.deepcopy(service['status']['traffic'])
  if change == 'unpinned-secret': entries[-1]['valueFrom']['secretKeyRef']['key'] = 'latest'
  if change == 'duplicate': entries.append(entries[0])
  if change == 'additional-env': entries.append({'name': 'UNEXPECTED', 'value': 'true'})
  if change == 'changed-origin': next(item for item in entries if item['name'] == 'PLATFORM_INTERNAL_URL')['value'] = 'https://other.invalid'
  if change == 'split-traffic': service['status']['traffic'] = [{'revisionName': 'first', 'percent': 50}, {'revisionName': 'second', 'percent': 50}]
  try: gate.production_bedrock_candidate_bindings(); raise AssertionError('unsafe baseline accepted: ' + change)
  except ValueError: pass
  entries[:], service['status']['traffic'] = clean_entries, clean_traffic
 assert output.read_text() == initial
 # After the first rollout the serving relay has both pinned Bedrock bindings.
 entries.extend([
   {'name': 'MATRIX_BEDROCK_AWS_ROLE_ARN', 'valueFrom': {'secretKeyRef': {
      'name': 'matrix-bedrock-relay-aws-role-production', 'key': '4'}}},
   {'name': 'MATRIX_FUNDED_BEDROCK_ROUTES', 'valueFrom': {'secretKeyRef': {
      'name': 'matrix-funded-bedrock-routes-production', 'key': '6'}}},
 ])
 gate.production_bedrock_candidate_bindings()
 candidate = output.read_text()[len(initial):]
 assert 'MATRIX_FUNDED_BEDROCK_ROUTES=matrix-funded-bedrock-routes-production:7' in candidate
 assert 'MATRIX_FUNDED_BEDROCK_ROUTES=matrix-funded-bedrock-routes-production:6' not in candidate
 for change in ['partial-bedrock', 'unpinned-bedrock', 'wrong-bedrock-secret']:
  clean_entries = copy.deepcopy(entries)
  if change == 'partial-bedrock': entries.pop()
  if change == 'unpinned-bedrock': entries[-1]['valueFrom']['secretKeyRef']['key'] = 'latest'
  if change == 'wrong-bedrock-secret': entries[-1]['valueFrom']['secretKeyRef']['name'] = 'unreviewed-routes'
  try: gate.production_bedrock_candidate_bindings(); raise AssertionError('unsafe Bedrock baseline accepted: ' + change)
  except ValueError: pass
  entries[:] = clean_entries
 assert output.read_text() == initial + candidate
`], { cwd: root, encoding: "utf8", timeout: 10_000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    expect(result.status, result.stderr).toBe(0);
  });

  it("downloads a signed GitHub blob without forwarding the API credential", () => {
    expect(verify(fixture(), { redirect: "https://results.blob.core.windows.net/archive" }).status).toBe(0);
  });
  it.each(["https://evil.example/archive", "http://results.blob.core.windows.net/archive",
    "https://results.blob.core.windows.net:444/archive", "https://user:password@results.blob.core.windows.net/archive"])(
    "rejects untrusted artifact redirect %s", redirect => {
      expect(verify(fixture(), { redirect }).status).toBe(1);
    });
  it("rejects absent production evidence and production dispatch from an unreviewed branch", () => {
    for (const ref of ["refs/heads/feature", "refs/heads/main"]) {
      const result = spawnSync("python3", ["scripts/verify-funded-relay-evidence.py", "configuration"], {
        cwd: root, encoding: "utf8", timeout: 10_000,
        env: { PATH: process.env.PATH, DEPLOY_ENVIRONMENT: "production", GITHUB_REF: ref },
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("production remains blocked");
    }
  });
  it("preserves staging bindings without any production acceptance request", () => {
    const directory = mkdtempSync(join(tmpdir(), "matrix-relay-env-"));
    try {
      const output = join(directory, "github-env");
      const result = spawnSync("python3", ["scripts/verify-funded-relay-evidence.py", "configuration"], {
        cwd: root, encoding: "utf8", timeout: 10_000,
        env: { PATH: process.env.PATH, DEPLOY_ENVIRONMENT: "staging", GITHUB_ENV: output, GITHUB_SHA: sha },
      });
      expect(result.status).toBe(0);
      const values = readFileSync(output, "utf8");
      expect(values).toContain("GATEWAY_TOKEN_SECRET=cloudflare-ai-gateway-token\n");
      expect(values).toContain("WORKERS_TOKEN_SECRET=cloudflare-workers-ai-token-preview\n");
      expect(values).toContain("WORKERS_TOKEN_VERSION=latest\n");
      expect(values).toContain(`CANDIDATE_TAG=relay-${sha.slice(0, 12)}\n`);
      expect(values).not.toContain("-production");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

function productionFixture() {
  return { ...fixture(), stage: "production", candidate: {
    revision: "matrix-ai-relay-00001-abc",
    image: `europe-west3-docker.pkg.dev/matrix-project/registry/matrix-ai-relay@${digest}`,
  } };
}
