import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { FUNDED_PROBE_CACHE_REVISION } from "../../packages/platform/src/database/funded-probe-cache-revision.js";
import { FUNDED_PRICING_REVIEW_REVISION } from "../../packages/platform/src/database/funded-pricing-review-revision.js";
import { PLATFORM_SCHEMA_REVISION } from "../../packages/platform/src/database/migration-revision.js";

describe("platform schema revision", () => {
  it("names the upstream preference audit revision constraint explicitly", async () => {
    const source = await readFile("packages/platform/src/database/migrations/ai-funded.ts", "utf8");
    expect(source).toContain(
      "CONSTRAINT ai_funded_upstream_preference_audit_revision_check CHECK (revision > previous_revision)",
    );
  });
  it("binds the independent shared probe cache schema to its own revision", async () => {
    const source = await readFile("packages/platform/src/database/funded-probe-cache-migration.ts");
    expect(FUNDED_PROBE_CACHE_REVISION.fingerprint).toBe(createHash("sha256").update(source).digest("hex"));
  });
  it("keeps the probe cache generation above the one production recorded with an older migration", () => {
    // Production recorded generation 3 with fingerprint 6374c420... before #3803 reused generation 3
    // for a changed migration, so every new revision failed startup with conflicting fingerprints.
    expect(FUNDED_PROBE_CACHE_REVISION.generation).toBeGreaterThan(3);
  });
  it("binds the independent pricing review schema to its own revision", async () => {
    const source = await readFile("packages/platform/src/database/funded-pricing-review-migration.ts");
    expect(FUNDED_PRICING_REVIEW_REVISION.fingerprint).toBe(createHash("sha256").update(source).digest("hex"));
  });
  it("changes whenever the ordered schema migrations change", async () => {
    const base = "packages/platform/src/database";
    const files = ["migrate.ts", "../ai-funded-reservation-indexes.ts", "../ai-funded-customer-charge-release.ts", "../speech/reservation-policy.ts", "../ai-funded-recovery-audit.ts", "../ai-funded-terminal-outcome.ts", "../ai-funded-usage-waiver-audit.ts", ...(await readdir(`${base}/migrations`))
      .filter((name) => name.endsWith(".ts") && name !== "whatsapp.ts")
      .map((name) => `migrations/${name}`)].sort();
    const digest = createHash("sha256");
    for (const file of files) {
      digest.update(file).update("\0").update(await readFile(`${base}/${file}`)).update("\0");
    }
    // Production already recorded a different generation-22 fingerprint before
    // this composed Preview schema landed. Reusing 22 must remain fail-closed.
    expect(PLATFORM_SCHEMA_REVISION.generation).toBeGreaterThan(22);
    expect(PLATFORM_SCHEMA_REVISION.fingerprint).toBe(digest.digest("hex"));
  });
  it("keeps the core generation above the one #4013 deployed with an older fingerprint", () => {
    // Main recorded generation 41 with this fingerprint; reusing 41 for a changed schema blocks startup.
    const deployed41 = "d78ae487e1259760b15add0fc719d6b62ad93cc6052ad1ea8493de7a1eaa9214";
    if (PLATFORM_SCHEMA_REVISION.fingerprint !== deployed41) expect(PLATFORM_SCHEMA_REVISION.generation).toBeGreaterThan(41);
  });
});

it('binds the Google tracking migration to its independent revision', async () => {
  const { GOOGLE_TRACKING_REVISION } = await import('../../packages/platform/src/billing/google-tracking-revision.js');
  const source = await readFile('packages/platform/src/billing/google-tracking-migration.ts');
  expect(GOOGLE_TRACKING_REVISION.fingerprint).toBe(createHash('sha256').update(source).digest('hex'));
});
