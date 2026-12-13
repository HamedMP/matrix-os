import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

// Fault detected: the Guardian log sink drifting from the spec'd filter,
// losing its dead-letter policy (400s would redeliver forever), or the
// script running gcloud with unvalidated operator input.

const run = promisify(execFile);
const SCRIPT = "scripts/observability/setup-guardian-log-sink.sh";
const FILTER = 'resource.type="cloud_run_revision" AND (severity>=WARNING OR jsonPayload.event=~"^journey\\.") AND jsonPayload.clerkUserId:*';
const VALID = [
  "--project", "matrix-os-test",
  "--ops-host", "ops.example.com",
  "--push-service-account", "guardian-push@matrix-os-test.iam.gserviceaccount.com",
  "--audience", "https://ops.example.com/ingest/pubsub",
];

async function dryRun(args: string[]) {
  // PATH without gcloud: a dry run must never need (or call) it.
  return run("bash", [SCRIPT, ...args, "--dry-run"], { env: { PATH: "/usr/bin:/bin" } });
}

async function rejected(args: string[]): Promise<{ code: number; stderr: string }> {
  try {
    await dryRun(args);
  } catch (err: unknown) {
    const e = err as { code: number; stderr: string; stdout: string };
    expect(e.stdout).not.toContain("gcloud ");
    return { code: e.code, stderr: e.stderr };
  }
  throw new Error("expected the script to reject its arguments");
}

describe("setup-guardian-log-sink.sh --dry-run", () => {
  it("prints the sink with the exact filter on the guardian topic", async () => {
    const { stdout } = await dryRun(VALID);
    expect(stdout).toContain(`'--log-filter=${FILTER}'`);
    expect(stdout).toContain("gcloud logging sinks create guardian-onboarding-sink pubsub.googleapis.com/projects/matrix-os-test/topics/guardian-onboarding");
    expect(stdout).toContain("gcloud pubsub topics create guardian-onboarding --project=matrix-os-test");
    expect(stdout).toMatch(/gcloud pubsub topics add-iam-policy-binding guardian-onboarding .*--role=roles\/pubsub\.publisher/);
  });

  it("creates the OIDC push subscription with a 5-attempt dead-letter policy", async () => {
    const { stdout } = await dryRun(VALID);
    expect(stdout).toContain("gcloud pubsub topics create guardian-onboarding-dlq --project=matrix-os-test");
    const push = stdout.split("\n").find(line => line.includes("gcloud pubsub subscriptions create guardian-onboarding-push"));
    expect(push).toBeDefined();
    expect(push).toContain("--push-endpoint=https://ops.example.com/ingest/pubsub");
    expect(push).toContain("--push-auth-service-account=guardian-push@matrix-os-test.iam.gserviceaccount.com");
    expect(push).toContain("--push-auth-token-audience=https://ops.example.com/ingest/pubsub");
    expect(push).toContain("--dead-letter-topic=projects/matrix-os-test/topics/guardian-onboarding-dlq");
    expect(push).toContain("--max-delivery-attempts=5");
    // Dead letters need a subscription to be retained at all.
    expect(stdout).toContain("gcloud pubsub subscriptions create guardian-onboarding-dlq-sub --topic=guardian-onboarding-dlq");
  });

  it("checks before creating each resource", async () => {
    const { stdout } = await dryRun(VALID);
    for (const check of [
      "gcloud pubsub topics describe guardian-onboarding --project=matrix-os-test",
      "gcloud pubsub topics describe guardian-onboarding-dlq --project=matrix-os-test",
      "gcloud logging sinks describe guardian-onboarding-sink --project=matrix-os-test",
      "gcloud pubsub subscriptions describe guardian-onboarding-push --project=matrix-os-test",
    ]) {
      expect(stdout).toContain(check);
    }
  });

  it.each([
    ["project", ["--project", "Bad_Project"]],
    ["ops host with a path", ["--ops-host", "ops.example.com/evil"]],
    ["ops host with shell metacharacters", ["--ops-host", "ops.example.com;rm -rf /"]],
    ["service account outside iam.gserviceaccount.com", ["--push-service-account", "someone@example.com"]],
    ["plain-http audience", ["--audience", "http://ops.example.com/ingest/pubsub"]],
  ])("rejects an invalid %s", async (_name, override) => {
    const args = [...VALID];
    const index = args.indexOf(override[0]!);
    args[index + 1] = override[1]!;
    const { code, stderr } = await rejected(args);
    expect(code).toBe(2);
    expect(stderr).toMatch(/invalid/i);
  });

  it("rejects missing and unknown arguments", async () => {
    expect((await rejected(VALID.slice(0, 6))).code).toBe(2);
    expect((await rejected([...VALID, "--bogus"])).code).toBe(2);
  });
});
