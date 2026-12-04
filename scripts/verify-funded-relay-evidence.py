#!/usr/bin/env python3
"""Verify reviewed metadata, not live acceptance; never execute archive content."""
import hashlib
import io
import json
import os
import re
import stat
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime, timedelta, timezone

MAX_ARCHIVE = 2 * 1024 * 1024
MAX_FILE = 128 * 1024
CHECKS = {"metering", "canary_metrics", "policy_health", "spend_fuse", "kill_switch",
          "auth_leakage", "surface_parity", "rollback", "review_gates", "public_docs"}
WORKFLOW = ".github/workflows/funded-ai-acceptance-evidence.yml"
ARTIFACT = "funded-ai-production-acceptance"
SECRETS = {"gatewayToken": ("GATEWAY_TOKEN", "cloudflare-ai-gateway-token-production"),
           "workersToken": ("WORKERS_TOKEN", "cloudflare-workers-ai-token-production"),
           "controlToken": ("CONTROL_TOKEN", "ai-relay-control-token"),
           "metadataSecret": ("METADATA_SECRET", "ai-relay-metadata-secret")}
RELAY_SECRET_ENV_NAMES = {"gatewayToken": "CLOUDFLARE_AI_GATEWAY_TOKEN",
                          "workersToken": "CLOUDFLARE_WORKERS_AI_TOKEN",
                          "controlToken": "AI_RELAY_CONTROL_TOKEN", "metadataSecret": "AI_RELAY_METADATA_SECRET"}
BEDROCK_SECRETS = {
    "awsRoleSecretVersion": ("MATRIX_BEDROCK_AWS_ROLE_ARN", "matrix-bedrock-relay-aws-role-production",
                             "MATRIX_BEDROCK_AWS_ROLE_SECRET_VERSION"),
    "routesSecretVersion": ("MATRIX_FUNDED_BEDROCK_ROUTES", "matrix-funded-bedrock-routes-production",
                            "MATRIX_BEDROCK_ROUTES_SECRET_VERSION"),
}
CONFIG_ENV = {"projectId": "GCP_PROJECT_ID", "region": "GCP_REGION",
              "relayService": "AI_RELAY_CLOUD_RUN_SERVICE",
              "relayServiceAccount": "AI_RELAY_CLOUD_RUN_SERVICE_ACCOUNT",
              "platformOrigin": "PLATFORM_INTERNAL_URL",
              "cloudflareGatewayUrl": "CLOUDFLARE_AI_GATEWAY_URL"}
REGISTRY_ENV = "MATRIX_FUNDED_AI_PRICING_REGISTRY_ENABLED"
REGISTRY_CONFIG = "pricingRegistryEnabled"
# Optional legacy review bindings. The historical bundle covers only unchanged rate versions.
BUNDLED_WORKERS_REVIEWS = {
    "DEEPSEEK_FLASH": "cloudflare-2026-10-15-deepseek-v4-flash-0731",
    "GLM_FULL": "cloudflare-2026-10-15-glm-5.3",
    "KIMI_CODE": "cloudflare-2026-10-15-kimi-k2.7-code",
    "GPT_OSS_120B": "cloudflare-2026-10-15-gpt-oss-120b",
    "DEEPSEEK_PRO": "cloudflare-2026-10-15-deepseek-v4-pro-0813",
    "QWEN_38": "cloudflare-2026-10-15-qwen3.8-27b",
    "GPT_OSS_20B": "cloudflare-2026-10-15-gpt-oss-20b",
}
OPTIONAL_WORKERS_REVIEWS = {
    "WORKERS": "cloudflare-2026-10-15-workers-eight",
    **BUNDLED_WORKERS_REVIEWS,
    "GEMMA_4": "cloudflare-2026-11-30-gemma-4-26b",
    "DEEPSEEK_V41_FLASH": "cloudflare-2026-11-12-deepseek-v4.1-flash-1017",
}
REVIEW_FIELDS = ("REVIEW_VERSION", "REVIEWED_AT", "VALID_THROUGH")
OPTIONAL_WORKERS_ENV = {f"MATRIX_FUNDED_{model}_PRICING_{field}"
                        for model in OPTIONAL_WORKERS_REVIEWS for field in REVIEW_FIELDS}
JEV_PRICING_ENV = tuple(f"MATRIX_JEV_PRICING_{field}" for field in REVIEW_FIELDS)
MANAGED_PRICING_ENV = tuple(f"MATRIX_FUNDED_{model}_PRICING_{field}"
                            for model in ("SONNET", "GLM") for field in REVIEW_FIELDS)
FIXED_ENV = {
    "MATRIX_FUNDED_AI_ENABLED": "true", "MATRIX_FUNDED_AI_RESERVATION_MODE": "usage",
    "MATRIX_FUNDED_AI_GLOBAL_CONCURRENCY": "16", "MATRIX_FUNDED_AI_RUNTIME_CONCURRENCY": "2",
    "MATRIX_FUNDED_AI_GLOBAL_RATE_LIMIT": "60", "MATRIX_FUNDED_AI_RATE_LIMIT": "20",
    "MATRIX_FUNDED_AI_BETAS": ",".join(("claude-code-20250219", "structured-outputs-2025-11-13",
        "interleaved-thinking-2025-05-14", "fine-grained-tool-streaming-2025-05-14",
        "thinking-token-count-2026-05-13", "context-management-2025-06-27", "prompt-caching-scope-2026-01-05",
        "mid-conversation-system-2026-04-07", "advisor-tool-2026-03-01", "effort-2025-11-24")),
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def matches(pattern, value):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "Duplicate JSON field")
        result[key] = value
    return result


def read_json(body):
    return json.loads(body, object_pairs_hook=unique_object)


def timestamp(value):
    require(matches(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z", value), "Noncanonical review date")
    return datetime.strptime(value, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)


def review_window(start, end, days):
    start, end = timestamp(start), timestamp(end)
    require(timedelta(0) < end - start <= timedelta(days=days), "Invalid review interval")
    require(start <= datetime.now(timezone.utc) < end, "Review is not current")


def archive_files(body):
    require(len(body) <= MAX_ARCHIVE, "Evidence archive too large")
    result = {}
    with zipfile.ZipFile(io.BytesIO(body)) as archive:
        require(1 <= len(archive.infolist()) <= 32, "Invalid evidence file count")
        total = 0
        for entry in archive.infolist():
            name = entry.filename
            require(matches(r"[a-z][a-z0-9_-]{0,63}\.(json|md)", name), "Invalid evidence path")
            require(name not in result, "Duplicate evidence path")
            require(not stat.S_ISLNK(entry.external_attr >> 16), "Evidence symlink rejected")
            require(not entry.flag_bits & 1 and entry.file_size <= MAX_FILE, "Invalid evidence entry")
            total += entry.file_size
            require(total <= MAX_ARCHIVE, "Expanded evidence archive too large")
            result[name] = archive.read(entry)
    return result


def optional_workers_bindings(pricing):
    bindings = {}
    reviews = set()
    for model, version in OPTIONAL_WORKERS_REVIEWS.items():
        names = [f"MATRIX_FUNDED_{model}_PRICING_{field}" for field in REVIEW_FIELDS]
        if not any(name in pricing for name in names):
            continue
        require(all(name in pricing for name in names), "Incomplete Workers AI review")
        require(pricing[names[0]] == version, "Unsupported Workers AI review")
        review_window(pricing[names[1]], pricing[names[2]], 31)
        bindings.update({name: pricing[name] for name in names})
        reviews.add(model)
    require("WORKERS" not in reviews or not reviews.intersection(BUNDLED_WORKERS_REVIEWS),
            "Overlapping Workers AI reviews")
    return bindings


def pricing_bindings(pricing, registry):
    variables = {**pricing, **({REGISTRY_ENV: "true"} if registry else {})}
    return "".join(f"|{key}={value}" for key, value in variables.items())


def emit_staging_pricing_bindings():
    require(os.environ["DEPLOY_ENVIRONMENT"] == "staging", "Staging pricing only")
    registry = os.environ.get(REGISTRY_ENV) == "true"
    pricing = {name: os.environ[name] for name in JEV_PRICING_ENV}
    if not registry:
        pricing.update({name: os.environ[name] for name in MANAGED_PRICING_ENV})
        pricing.update(optional_workers_bindings({name: os.environ[name] for name in OPTIONAL_WORKERS_ENV
                                                  if os.environ.get(name)}))
    require(all("|" not in value for value in pricing.values()), "Invalid pricing binding delimiter")
    emit_env({"RELAY_PRICING_BINDINGS": pricing_bindings(pricing, registry)})


def verify_deployment_origins(config):
    require(matches(r"[a-z][a-z0-9-]{4,62}", config["projectId"]), "Invalid project")
    require(matches(r"[a-z]+-[a-z]+\d", config["region"]), "Invalid region")
    require(config["relayService"] in {"matrix-ai-relay", "matrix-ai-relay-production"}, "Production Relay required")
    require(matches(r"[a-z][a-z0-9-]{4,29}@" + re.escape(config["projectId"]) + r"\.iam\.gserviceaccount\.com",
                    config["relayServiceAccount"]), "Invalid production service account")
    require("preview" not in config["relayServiceAccount"], "Preview service account rejected")
    require(config["platformOrigin"] == "https://app.matrix-os.com", "Canonical production Platform required")
    gateway = config["cloudflareGatewayUrl"]
    require(matches(r"https://gateway\.ai\.cloudflare\.com/v1/[a-f0-9]{32}/[A-Za-z0-9_-]{1,64}/anthropic", gateway),
            "Official gateway required")
    require(not re.search(r"preview|staging|canary|dev", gateway, re.I), "Preview upstream rejected")


def verify_configuration(config):
    expected_fields = set(CONFIG_ENV) | {"secretVersions", "pricing"}
    if REGISTRY_CONFIG in config:
        require(config[REGISTRY_CONFIG] is True, "Invalid registry mode")
        expected_fields.add(REGISTRY_CONFIG)
    if "bedrock" in config:
        bedrock = config["bedrock"]
        require(isinstance(bedrock, dict) and set(bedrock) == set(BEDROCK_SECRETS)
                and all(matches(r"[1-9]\d{0,9}", version) for version in bedrock.values()),
                "Invalid Bedrock secret versions")
        expected_fields.add("bedrock")
    require(set(config) == expected_fields, "Invalid configuration fields")
    verify_deployment_origins(config)
    require(set(config["secretVersions"]) == set(SECRETS), "Invalid secret version fields")
    require(all(matches(r"[1-9]\d{0,9}", value) for value in config["secretVersions"].values()), "Numeric secret versions required")
    pricing = config["pricing"]
    expected = set() if config.get(REGISTRY_CONFIG) else set(optional_workers_bindings(pricing))
    for model, version, days in (("SONNET", "anthropic-2026-08-31-standard", 31),
                                 ("GLM", "cloudflare-2026-09-10-glm-flash", 31),
                                 ("JEV", "typesafe-jev-input-2026-09", 90)):
        if config.get(REGISTRY_CONFIG) and model != "JEV":
            continue
        prefix = "MATRIX_" + ("" if model == "JEV" else "FUNDED_") + model + "_PRICING_"
        expected.update(prefix + field for field in REVIEW_FIELDS)
        require(pricing[prefix + "REVIEW_VERSION"] == version, "Unsupported price review")
        review_window(pricing[prefix + "REVIEWED_AT"], pricing[prefix + "VALID_THROUGH"], days)
    require(set(pricing) == expected, "Invalid pricing fields")


def verified_bedrock_secrets(config):
    bedrock = config.get("bedrock", {})
    bindings = {}
    for field, (name, secret, version_env) in BEDROCK_SECRETS.items():
        version = bedrock.get(field, "")
        require(os.environ.get(version_env, "") == version, "Bedrock secret versions differ from reviewed evidence")
        if version:
            bindings[name] = {"name": secret, "key": version}
    return bindings


def registry_mode_matches(config):
    registry = config.get(REGISTRY_CONFIG, False)
    mode = os.environ.get(REGISTRY_ENV, "")
    return mode in {"", "false", "true"} and (mode == "true") == registry


def verify_evidence(body, receipt_hash, source, run, repository, stage):
    require(matches(r"[a-f0-9]{40}", source), "Exact source required")
    require(run["head_sha"] == source and run["head_branch"] == "main" and
            run["event"] == "workflow_dispatch" and run["conclusion"] == "success" and
            run["path"] == WORKFLOW and run["repository"]["full_name"] == repository and
            run["head_repository"]["full_name"] == repository, "Untrusted acceptance run")
    files = archive_files(body)
    require(matches(r"[a-f0-9]{64}", receipt_hash), "Reviewed receipt hash required")
    require(hashlib.sha256(files["receipt.json"]).hexdigest() == receipt_hash, "Receipt hash mismatch")
    receipt = read_json(files["receipt.json"])
    require(set(receipt) == {"schemaVersion", "sourceSha", "stage", "reviewedAt", "validThrough", "configuration", "checks"}
            | ({"candidate"} if receipt["stage"] == "production" else set()), "Invalid receipt fields")
    require(type(receipt["schemaVersion"]) is int and receipt["schemaVersion"] == 1 and
            receipt["sourceSha"] == source and receipt["stage"] == stage and stage in {"preview", "production"},
            "Evidence source or stage mismatch")
    review_window(receipt["reviewedAt"], receipt["validThrough"], 7)
    verify_configuration(receipt["configuration"])
    checks = CHECKS | ({"pricing_registry"} if receipt["configuration"].get(REGISTRY_CONFIG) else set())
    if receipt["configuration"].get("bedrock"):
        checks.add("bedrock_qualification")
    require(set(receipt["checks"]) == checks, "Missing GA evidence")
    paths = {"receipt.json"}
    for check in receipt["checks"].values():
        require(set(check) == {"status", "path", "sha256"} and check["status"] == "passed", "GA gate not passed")
        path = check["path"]
        require(path != "receipt.json" and path in files and len(files[path]) > 0, "Evidence file missing")
        require(matches(r"[a-f0-9]{64}", check["sha256"]) and
                hashlib.sha256(files[path]).hexdigest() == check["sha256"], "Evidence hash mismatch")
        paths.add(path)
    require(set(files) == paths, "Unreferenced evidence files")
    if stage == "production":
        candidate = receipt["candidate"]
        require(set(candidate) == {"revision", "image"}, "Invalid candidate fields")
        config = receipt["configuration"]
        require(matches(re.escape(config["relayService"]) + r"-[a-z0-9-]{1,40}", candidate["revision"]), "Invalid candidate revision")
        require(matches(re.escape(config["region"] + "-docker.pkg.dev/" + config["projectId"])
                        + r"/[a-z0-9-]+/matrix-ai-relay@sha256:[a-f0-9]{64}", candidate["image"]), "Pinned candidate image required")
    return receipt


def verify_candidate(receipt, candidate):
    require(receipt["stage"] == "production" and receipt["candidate"] == candidate, "Candidate evidence mismatch")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        return None


def fetch_bytes(url, limit, token=None, accept="application/vnd.github+json"):
    headers = {"Accept": accept, "User-Agent": "matrix-funded-release-gate"}
    if token:
        headers["Authorization"] = "Bearer " + token
    with urllib.request.build_opener(NoRedirect).open(urllib.request.Request(url, headers=headers), timeout=10) as response:
        body = response.read(limit + 1)
        require(len(body) <= limit, "Response exceeds evidence limit")
        return body


def github_api(path):
    require(matches(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", os.environ["GITHUB_REPOSITORY"]), "Invalid repository")
    return read_json(fetch_bytes("https://api.github.com/repos/" + os.environ["GITHUB_REPOSITORY"] + path,
                                MAX_FILE, os.environ["GH_TOKEN"]))


def download_archive(path):
    url = "https://api.github.com/repos/" + os.environ["GITHUB_REPOSITORY"] + path
    try:
        return fetch_bytes(url, MAX_ARCHIVE, os.environ["GH_TOKEN"], "application/octet-stream")
    except urllib.error.HTTPError as error:
        require(error.code in {302, 303}, "Artifact download failed")
        location = error.headers.get("Location", "")
        parsed = urllib.parse.urlsplit(location)
        require(parsed.scheme == "https" and parsed.hostname is not None and
                (parsed.hostname.endswith(".blob.core.windows.net") or parsed.hostname.endswith(".actions.githubusercontent.com")
                 or parsed.hostname == "release-assets.githubusercontent.com") and
                parsed.username is None and parsed.password is None and parsed.port in {None, 443}, "Untrusted artifact redirect")
        # Never forward the GitHub token to the signed blob/release download.
        return fetch_bytes(location, MAX_ARCHIVE, accept="application/octet-stream")


def load_evidence(stage):
    run_id = os.environ["MATRIX_FUNDED_AI_ACCEPTANCE_RUN_ID"]
    require(matches(r"[1-9]\d{0,19}", run_id), "Reviewed acceptance run required")
    run = github_api("/actions/runs/" + run_id)
    require(run.get("status") == "completed", "Completed acceptance run required")
    require(run.get("conclusion") == "success", "Successful acceptance run required")
    artifacts = github_api("/actions/runs/" + run_id + "/artifacts?per_page=100")
    require(artifacts["total_count"] <= 100, "Too many acceptance artifacts")
    selected = [item for item in artifacts["artifacts"] if item["name"] == ARTIFACT]
    require(len(selected) == 1 and not selected[0]["expired"] and selected[0]["size_in_bytes"] <= MAX_ARCHIVE,
            "Current acceptance artifact required")
    artifact_id = selected[0]["id"]
    require(type(artifact_id) is int and artifact_id > 0, "Invalid artifact ID")
    body = download_archive("/actions/artifacts/" + str(artifact_id) + "/zip")
    return verify_evidence(body, os.environ["MATRIX_FUNDED_AI_ACCEPTANCE_RECEIPT_SHA256"],
                           os.environ["GITHUB_SHA"], run, os.environ["GITHUB_REPOSITORY"], stage)


def emit_env(values):
    # All values are validated scalar IDs/URLs; GitHub command injection is rejected.
    require(all(isinstance(value, str) and "\n" not in value and "\r" not in value for value in values.values()), "Invalid environment output")
    with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as output:
        for key, value in values.items():
            output.write(key + "=" + value + "\n")


def candidate_tag():
    source = os.environ["GITHUB_SHA"]
    require(matches(r"[a-f0-9]{40}", source), "Exact candidate source required")
    return "relay-" + source[:12]


def configuration():
    environment = os.environ["DEPLOY_ENVIRONMENT"]
    tag = candidate_tag()
    if os.environ.get("PRODUCTION_BEDROCK_CANDIDATE") == "true":
        require_production_bedrock_candidate()
        emit_env({"CANDIDATE_TAG": tag})
        return
    if environment == "staging":
        emit_env({"GATEWAY_TOKEN_SECRET": "cloudflare-ai-gateway-token", "WORKERS_TOKEN_SECRET": "cloudflare-workers-ai-token-preview",
                  "CONTROL_TOKEN_SECRET": "ai-relay-control-token", "METADATA_SECRET_SECRET": "ai-relay-metadata-secret",
                  "CANDIDATE_TAG": tag,
                  **{prefix + "_VERSION": "latest" for prefix, _ in SECRETS.values()}})
        return
    require(environment == "production" and os.environ["GITHUB_REF"] == "refs/heads/main", "Production requires reviewed main source")
    stage = "production" if os.environ.get("PROMOTE") == "true" else "preview"
    receipt = load_evidence(stage)
    config = receipt["configuration"]
    require(all(os.environ.get(key) == config[field] for field, key in CONFIG_ENV.items()) and
            registry_mode_matches(config), "Reviewed deployment configuration mismatch")
    bedrock = verified_bedrock_secrets(config)
    values = {"CANDIDATE_TAG": tag,
              "RELAY_PRICING_BINDINGS": pricing_bindings(config["pricing"], config.get(REGISTRY_CONFIG, False)),
              "RELAY_BEDROCK_SECRETS": "".join(f",{name}={ref['name']}:{ref['key']}" for name, ref in bedrock.items())}
    for key, (prefix, secret) in SECRETS.items():
        values[prefix + "_SECRET"] = secret
        values[prefix + "_VERSION"] = config["secretVersions"][key]
    emit_env(values)


def cloud_json(kind, name):
    require(matches(r"[a-z][a-z0-9-]{0,62}", name), "Invalid cloud resource")
    result = subprocess.run(["gcloud", "run", kind, "describe", name, "--project", os.environ["GCP_PROJECT_ID"],
                             "--region", os.environ["GCP_REGION"], "--format=json", "--quiet"],
                            capture_output=True, timeout=30, check=True)
    require(len(result.stdout) <= MAX_FILE, "Cloud metadata too large")
    return read_json(result.stdout)


def require_production_bedrock_candidate():
    require(os.environ.get("DEPLOY_ENVIRONMENT") == "production" and
            os.environ.get("GITHUB_REF") == "refs/heads/main" and os.environ.get("PROMOTE") == "false" and
            matches(r"[a-f0-9]{40}", os.environ.get("EXPECTED_SHA")) and
            os.environ.get("EXPECTED_SHA") == os.environ.get("GITHUB_SHA"),
            "Bedrock candidate requires a pinned production main source and no promotion")


def production_bedrock_candidate_bindings():
    require_production_bedrock_candidate()
    config = {field: os.environ[key] for field, key in CONFIG_ENV.items()}
    verify_deployment_origins(config)
    service = cloud_json("services", config["relayService"])
    rollout, = [target for target in service["status"]["traffic"] if target.get("percent", 0) > 0]
    require(rollout["percent"] == 100 and not rollout.get("latestRevision"), "Pinned serving Relay revision required")
    serving = cloud_json("revisions", rollout["revisionName"])
    require(serving["spec"]["serviceAccountName"] == config["relayServiceAccount"],
            "Serving Relay account differs from production configuration")
    container, = serving["spec"]["containers"]
    entries = container["env"]
    env = {item["name"]: item for item in entries}
    require(len(env) == len(entries), "Duplicate serving Relay environment")
    expected = {**FIXED_ENV, "PLATFORM_INTERNAL_URL": config["platformOrigin"],
                "CLOUDFLARE_AI_GATEWAY_URL": config["cloudflareGatewayUrl"]}
    require(all(env.get(name) == {"name": name, "value": value} for name, value in expected.items()),
            "Serving Relay settings differ from production configuration")
    registry = REGISTRY_ENV in env
    require(registry_mode_matches({REGISTRY_CONFIG: registry}) and (not registry or
            env[REGISTRY_ENV] == {"name": REGISTRY_ENV, "value": "true"}), "Serving Relay registry mode mismatch")
    pricing_names = set(JEV_PRICING_ENV)
    if not registry:
        pricing_names.update(MANAGED_PRICING_ENV)
        pricing_names.update(OPTIONAL_WORKERS_ENV & set(env))
    expected_names = (set(expected) | pricing_names | set(RELAY_SECRET_ENV_NAMES.values()) |
                      ({REGISTRY_ENV} if registry else set()))
    bedrock_names = {name for name, _, _ in BEDROCK_SECRETS.values()}
    require(set(env) in (expected_names, expected_names | bedrock_names), "Unexpected serving Relay settings")
    for name, secret, _ in BEDROCK_SECRETS.values():
        if name in env:
            version = env[name].get("valueFrom", {}).get("secretKeyRef", {}).get("key")
            ref = {"name": secret, "key": version}
            require(matches(r"[1-9]\d{0,9}", version) and
                    env[name] == {"name": name, "valueFrom": {"secretKeyRef": ref}},
                    "Expected pinned serving Bedrock secret")
    pricing = {name: env[name]["value"] for name in sorted(pricing_names)}
    for name, value in pricing.items():
        require(env[name] == {"name": name, "value": value}, "Expected literal Relay pricing binding")
        if name.endswith("_REVIEW_VERSION"):
            require(matches(r"[A-Za-z0-9._-]{1,128}", value), "Invalid serving Relay pricing version")
        else:
            timestamp(value)
    # Copy the existing price windows verbatim. This deployment never renews a price.
    values = {"RELAY_PRICING_BINDINGS": pricing_bindings(pricing, registry)}
    for field, (prefix, secret) in SECRETS.items():
        name = RELAY_SECRET_ENV_NAMES[field]
        ref = env[name]["valueFrom"]["secretKeyRef"]
        require(env[name] == {"name": name, "valueFrom": {"secretKeyRef": ref}} and
                ref.get("name") == secret and matches(r"[1-9]\d{0,9}", ref.get("key")),
                "Expected pinned serving Relay secret")
        values.update({prefix + "_SECRET": secret, prefix + "_VERSION": ref["key"]})
    config["bedrock"] = {field: os.environ.get(version_env, "")
                         for field, (_, _, version_env) in BEDROCK_SECRETS.items()}
    require(all(matches(r"[1-9]\d{0,9}", version) for version in config["bedrock"].values()),
            "Pinned Bedrock role and routes are required")
    bedrock = verified_bedrock_secrets(config)
    values["RELAY_BEDROCK_SECRETS"] = "".join(f",{name}={ref['name']}:{ref['key']}" for name, ref in bedrock.items())
    emit_env(values)


def deployment_preflight():
    environment = os.environ["DEPLOY_ENVIRONMENT"]
    require(environment in {"production", "staging"}, "Known Relay environment required")
    require(environment != "production" or os.environ["GITHUB_REF"] == "refs/heads/main", "Production main required")
    tag = candidate_tag()
    service = cloud_json("services", os.environ["AI_RELAY_CLOUD_RUN_SERVICE"])
    # gcloud rejects --no-traffic on service creation. A separately prepared
    # inert baseline is necessary; never bootstrap an enabled first revision.
    require(service.get("status", {}).get("latestReadyRevisionName"), "Existing safe Relay baseline required")
    require(not any(row.get("tag") == tag for row in service["status"].get("traffic", [])),
            "Candidate tag already exists; leave it unchanged and review reuse separately")
    fingerprint = traffic_fingerprint(service)
    previous = os.environ.get("CANDIDATE_BASELINE_TRAFFIC_SHA256")
    require(previous is None or previous == fingerprint, "Existing Relay routes changed during candidate construction")
    emit_env({"CANDIDATE_BASELINE_TRAFFIC_SHA256": fingerprint})


def traffic_fingerprint(service, exclude_tag=None):
    status = service["status"]
    traffic, tags = {}, {}
    for target in status["traffic"]:
        revision = status.get("latestReadyRevisionName") if target.get("latestRevision") else target.get("revisionName")
        require(matches(r"[a-z][a-z0-9-]{0,62}", revision), "Unresolved Relay route")
        percent = target.get("percent", 0)
        require(type(percent) is int and 0 <= percent <= 100, "Invalid Relay traffic percentage")
        if percent:
            traffic[revision] = traffic.get(revision, 0) + percent
        tag = target.get("tag")
        if tag and tag != exclude_tag:
            require(tag not in tags, "Duplicate Relay tag")
            tags[tag] = {"revision": revision, "url": target.get("url")}
    require(sum(traffic.values()) == 100, "Complete default Relay traffic required")
    snapshot = json.dumps({"traffic": traffic, "tags": tags}, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(snapshot).hexdigest()


def candidate_target(service):
    tag = candidate_tag()
    status = service["status"]
    targets = [target for target in status["traffic"] if target.get("tag") == tag]
    require(len(targets) == 1, "Unique source-owned candidate tag required")
    origin = status.get("url")
    require(matches(r"https://[a-z0-9-]+\.a\.run\.app", origin), "Invalid Relay service URL")
    require(targets[0].get("url") == "https://" + tag + "---" + origin[8:], "Invalid candidate URL")
    return targets[0]


def candidate_isolation():
    service = cloud_json("services", os.environ["AI_RELAY_CLOUD_RUN_SERVICE"])
    status = service["status"]
    target = candidate_target(service)
    require(target.get("revisionName") == os.environ["CANDIDATE_REVISION"], "Candidate tag mismatch")
    revision_name = target["revisionName"]
    for target in status["traffic"]:
        resolved = status.get("latestReadyRevisionName") if target.get("latestRevision") else target.get("revisionName")
        require(resolved != revision_name or target.get("percent", 0) == 0, "Candidate receives default traffic")
    revision = cloud_json("revisions", revision_name)
    container, = revision["spec"]["containers"]
    require(container["image"] == os.environ["IMAGE_DIGEST"] and
            revision["metadata"]["labels"].get("matrix-source-sha") == os.environ["GITHUB_SHA"] and
            any(item["type"] == "Ready" and item["status"] == "True" for item in revision["status"]["conditions"]),
            "Candidate provenance/readiness mismatch")
    previous = os.environ["CANDIDATE_BASELINE_TRAFFIC_SHA256"]
    require(matches(r"[a-f0-9]{64}", previous) and traffic_fingerprint(service, candidate_tag()) == previous,
            "Existing Relay routes changed during candidate construction")


def promotion():
    require(os.environ["DEPLOY_ENVIRONMENT"] == "production" and os.environ["GITHUB_REF"] == "refs/heads/main", "Production main required")
    receipt = load_evidence("production")
    config = receipt["configuration"]
    require(all(os.environ.get(key) == config[field] for field, key in CONFIG_ENV.items()) and
            registry_mode_matches(config), "Reviewed deployment configuration mismatch")
    service = cloud_json("services", config["relayService"])
    target = candidate_target(service)
    revision = cloud_json("revisions", target["revisionName"])
    container, = revision["spec"]["containers"]
    require(not container.get("command") and not container.get("args") and
            not container.get("volumeMounts") and not revision["spec"].get("volumes"), "Candidate runtime overrides rejected")
    verify_candidate(receipt, {"revision": target["revisionName"], "image": container["image"]})
    require(revision["metadata"]["labels"].get("matrix-source-sha") == receipt["sourceSha"] and
            revision["spec"]["serviceAccountName"] == config["relayServiceAccount"] and
            any(item["type"] == "Ready" and item["status"] == "True" for item in revision["status"]["conditions"]),
            "Candidate source/account/readiness mismatch")
    annotations = revision["metadata"].get("annotations", {})
    limits = container.get("resources", {}).get("limits", {})
    require(revision["spec"].get("containerConcurrency") == 32 and revision["spec"].get("timeoutSeconds") == 900 and
            limits.get("cpu") in {"1", "1000m"} and limits.get("memory") == "512Mi" and
            annotations.get("autoscaling.knative.dev/maxScale") == "3" and
            annotations.get("autoscaling.knative.dev/minScale", "0") == "0", "Candidate resource bounds mismatch")
    entries = container["env"]
    require(len({item["name"] for item in entries}) == len(entries), "Duplicate candidate environment")
    env = {item["name"]: item for item in entries}
    expected = {**FIXED_ENV,
                "PLATFORM_INTERNAL_URL": config["platformOrigin"], "CLOUDFLARE_AI_GATEWAY_URL": config["cloudflareGatewayUrl"],
                **config["pricing"]}
    if config.get(REGISTRY_CONFIG):
        expected[REGISTRY_ENV] = "true"
    require(all(env.get(key, {}).get("value") == value for key, value in expected.items()), "Candidate runtime configuration mismatch")
    for key, (_, secret) in SECRETS.items():
        name = RELAY_SECRET_ENV_NAMES[key]
        require(env.get(name, {}).get("valueFrom", {}).get("secretKeyRef") ==
                {"name": secret, "key": config["secretVersions"][key]}, "Candidate secret mismatch")
    bedrock = verified_bedrock_secrets(config)
    for name, ref in bedrock.items():
        require(env.get(name, {}).get("valueFrom", {}).get("secretKeyRef") == ref,
                "Candidate Bedrock secret mismatch")
    require(set(env) == set(expected) | {"CLOUDFLARE_AI_GATEWAY_TOKEN", "CLOUDFLARE_WORKERS_AI_TOKEN",
                                        "AI_RELAY_CONTROL_TOKEN", "AI_RELAY_METADATA_SECRET"} | set(bedrock),
            "Unreviewed candidate environment")
    emit_env({"CANDIDATE_URL": target["url"], "CANDIDATE_REVISION": target["revisionName"]})


def import_evidence():
    require(os.environ["GITHUB_REF"] == "refs/heads/main", "Evidence import requires main")
    asset_id, archive_hash = os.environ["EVIDENCE_ASSET_ID"], os.environ["EVIDENCE_ARCHIVE_SHA256"]
    require(matches(r"[1-9]\d{0,19}", asset_id) and matches(r"[a-f0-9]{64}", archive_hash), "Invalid evidence asset pin")
    body = download_archive("/releases/assets/" + asset_id)
    require(hashlib.sha256(body).hexdigest() == archive_hash, "Evidence asset hash mismatch")
    files = archive_files(body)
    # Structural validation only; administrator review pins the subsequent run and receipt.
    receipt = read_json(files["receipt.json"])
    run = {"head_sha": os.environ["GITHUB_SHA"], "head_branch": "main", "event": "workflow_dispatch",
           "conclusion": "success", "path": WORKFLOW,
           "repository": {"full_name": os.environ["GITHUB_REPOSITORY"]},
           "head_repository": {"full_name": os.environ["GITHUB_REPOSITORY"]}}
    verify_evidence(body, hashlib.sha256(files["receipt.json"]).hexdigest(), os.environ["GITHUB_SHA"], run,
                    os.environ["GITHUB_REPOSITORY"], receipt["stage"])
    os.mkdir("funded-ai-evidence", 0o700)
    for name, content in files.items():
        with open("funded-ai-evidence/" + name, "xb") as output:
            output.write(content)


if __name__ == "__main__":
    try:
        {"configuration": configuration, "promotion": promotion, "import": import_evidence,
         "staging-pricing-bindings": emit_staging_pricing_bindings,
         "deployment-preflight": deployment_preflight, "candidate-isolation": candidate_isolation,
         "production-bedrock-candidate-bindings": production_bedrock_candidate_bindings}[sys.argv[1]]()
    except (KeyError, ValueError, TypeError, OSError, subprocess.SubprocessError, zipfile.BadZipFile):
        if sys.argv[1] == "staging-pricing-bindings":
            print("Workers AI review must match the supported version and a current UTC window of at most 31 days.",
                  file=sys.stderr)
        else:
            print("Funded Relay release evidence/configuration verification failed; production remains blocked.", file=sys.stderr)
        sys.exit(1)
