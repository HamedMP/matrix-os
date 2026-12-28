import { beforeEach, describe, expect, it } from "vitest";
import {
  ClerkPartiesConfigurationError,
  createClerkPartyPolicy,
  loadClerkPartiesConfig,
  MATRIX_PAGE_ORIGIN,
} from "../../packages/platform/src/clerk-parties.js";

const production = {
  NEXT_PUBLIC_MATRIX_APP_URL: "https://app.matrix-os.com",
  MATRIX_API_ORIGIN: "https://api.matrix-os.com",
  MATRIX_APP_DOMAIN_HOSTS: "app.matrix-os.com, app.localhost",
  MATRIX_CODE_DOMAIN_HOSTS: "code.matrix-os.com",
};
const PRODUCTION_PAGES = ["https://app.matrix-os.com", "https://api.matrix-os.com", "https://code.matrix-os.com"];

describe("the list of pages a Clerk sign-in may come from", () => {
  it("watches by default and starts from the pages this platform serves itself", () => {
    expect(loadClerkPartiesConfig(production)).toEqual({ mode: "watch", parties: PRODUCTION_PAGES, unusable: 0 });
    // Before anything is configured the canonical production origins apply.
    expect(loadClerkPartiesConfig({}).parties).toEqual(["https://app.matrix-os.com", "https://api.matrix-os.com"]);
  });

  it("follows a preview's own hosts instead of the production ones", () => {
    const tag = "pr-7---matrix-platform-preview-abc-ey.a.run.app";
    const { parties } = loadClerkPartiesConfig({
      MATRIX_APP_ORIGIN: "https://preview.matrix-os.com",
      PLATFORM_PUBLIC_URL: `https://${tag}`,
      MATRIX_APP_DOMAIN_HOSTS: `preview.matrix-os.com,${tag}`,
    });
    expect(parties).toEqual(["https://preview.matrix-os.com", `https://${tag}`]);
  });

  it("adds reviewed extra pages and keeps a local http page", () => {
    const { parties, unusable } = loadClerkPartiesConfig({
      ...production, NEXT_PUBLIC_MATRIX_APP_URL: "http://localhost:3000",
      CLERK_AUTHORIZED_PARTIES: " https://partner.example , https://app.matrix-os.com ",
    });
    expect(unusable).toBe(0);
    expect(parties).toContain("http://localhost:3000");
    expect(parties).toContain("https://partner.example");
    expect(parties.filter(party => party === "https://app.matrix-os.com")).toHaveLength(1);
  });

  // An empty value is how the deployment passes "no extra pages": the platform's own pages still count.
  it.each([undefined, "", "   "])("never turns an empty list (%j) into refusing everybody", list => {
    const config = loadClerkPartiesConfig({ ...production, CLERK_AUTHORIZED_PARTIES_MODE: "enforce", CLERK_AUTHORIZED_PARTIES: list });
    expect(config).toEqual({ mode: "enforce", parties: PRODUCTION_PAGES, unusable: 0 });
  });

  const wrong = [",", "https://*.matrix-os.com", "https://app.matrix-os.com/", "https://app.matrix-os.com/sign-in", "app.matrix-os.com",
    "http://app.matrix-os.com", "https://user@app.matrix-os.com", "HTTPS://APP.MATRIX-OS.COM", "https://app.matrix-os.com:443", "null",
    Array.from({ length: 33 }, (_, i) => `https://p${i}.example`).join(",")];
  it.each(wrong)("does not start enforcing with a wrong list: %s", list => {
    const env = { ...production, CLERK_AUTHORIZED_PARTIES: list };
    expect(() => loadClerkPartiesConfig({ ...env, CLERK_AUTHORIZED_PARTIES_MODE: "enforce" })).toThrow(ClerkPartiesConfigurationError);
    // Watching must never keep a platform from starting; it reports the problem instead.
    const watching = loadClerkPartiesConfig(env);
    expect(watching.mode).toBe("watch");
    expect(watching.unusable).toBeGreaterThan(0);
    expect(watching.parties).toEqual(PRODUCTION_PAGES);
  });

  it("does not start enforcing when its own page address is unusable", () => {
    expect(() => loadClerkPartiesConfig({ ...production, MATRIX_APP_ORIGIN: "http://app.matrix-os.com", CLERK_AUTHORIZED_PARTIES_MODE: "enforce" }))
      .toThrow(ClerkPartiesConfigurationError);
  });

  it.each(["enforced", "ENFORCE", "true", "off"])("refuses an unknown step %j instead of quietly watching", mode => {
    expect(() => loadClerkPartiesConfig({ ...production, CLERK_AUTHORIZED_PARTIES_MODE: mode })).toThrow(ClerkPartiesConfigurationError);
  });

  it("names only the setting in a configuration error", () => {
    try {
      loadClerkPartiesConfig({ ...production, CLERK_AUTHORIZED_PARTIES_MODE: "enforce", CLERK_AUTHORIZED_PARTIES: "https://private-value.example/x" });
      expect.unreachable();
    } catch (error: unknown) {
      expect(String(error)).toContain("CLERK_AUTHORIZED_PARTIES");
      expect(String(error)).not.toContain("private-value");
    }
  });
});

describe("checking the page of a Clerk sign-in", () => {
  let lines: Array<Record<string, unknown>>;
  let outcomes: string[];
  let time = 0;
  const policy = (mode: "watch" | "enforce") => createClerkPartyPolicy({ mode, parties: PRODUCTION_PAGES, unusable: 0 }, {
    now: () => time,
    log: (_severity, event, fields) => { lines.push({ event, ...fields }); },
    count: outcome => { outcomes.push(outcome); },
  });
  beforeEach(() => { lines = []; outcomes = []; time = 0; });

  it.each(PRODUCTION_PAGES)("accepts %s in both steps without a log line", page => {
    expect(policy("watch").admits(page)).toBe(true);
    expect(policy("enforce").admits(page)).toBe(true);
    expect(lines).toEqual([]);
    expect(outcomes).toEqual(["listed", "listed"]);
  });

  it.each([undefined, null, ""])("accepts a sign-in without a page (%j): phones and server-made sign-ins have none", azp => {
    expect(policy("watch").admits(azp)).toBe(true);
    expect(policy("enforce").admits(azp)).toBe(true);
    expect(outcomes).toEqual(["absent", "absent"]);
    expect(lines).toEqual([]);
  });

  const unlisted = [
    ["another page", "https://other.example"],
    ["the public site, which never calls the platform", "https://matrix-os.com"],
    ["another Matrix page", "https://make.matrix-os.com"],
    ["a host that only starts the same", "https://app.matrix-os.com.other.example"],
    ["a host that only ends the same", "https://notapp.matrix-os.com"],
    ["a deeper host", "https://x.app.matrix-os.com"],
    ["letters that look the same", "https://app.mаtrix-os.com"],
    ["another scheme", "http://app.matrix-os.com"],
    ["another port", "https://app.matrix-os.com:8443"],
    ["a preview host", "https://pr-7---matrix-platform-preview-abc-ey.a.run.app"],
    ["an opaque origin", "null"],
    ["something that is no text", 42],
  ] as const;
  it.each(unlisted)("%s: watching accepts and reports, enforcing refuses", (_name, azp) => {
    expect(policy("watch").admits(azp)).toBe(true);
    expect(policy("enforce").admits(azp)).toBe(false);
    expect(outcomes).toEqual(["unlisted", "unlisted"]);
    expect(lines.map(line => [line.event, line.mode, line.count])).toEqual([
      ["auth.clerk_party_unlisted", "watch", 1], ["auth.clerk_party_unlisted", "enforce", 1]]);
  });

  it("accepts a page only where the caller names it", () => {
    const enforcing = policy("enforce");
    expect(enforcing.admits(MATRIX_PAGE_ORIGIN, [MATRIX_PAGE_ORIGIN])).toBe(true);
    expect(enforcing.admits(MATRIX_PAGE_ORIGIN)).toBe(false);
  });

  it("writes only a plain origin, never what else came with it", () => {
    const watching = policy("watch");
    for (const azp of ["https://user:pass@other.example/path?email=a@b.c#x", `https://${"a".repeat(400)}.example`, "user_2abc", { sub: "user_2abc" }]) watching.admits(azp);
    expect(lines.map(line => line.origin)).toEqual(["unreadable"]);
    watching.admits("https://other.example");
    watching.admits("chrome-extension://abcdefghijklmnop");
    expect(lines.slice(1).map(line => line.origin)).toEqual(["https://other.example", "chrome-extension://abcdefghijklmnop"]);
    for (const line of lines) expect(Object.keys(line).sort()).toEqual(["count", "event", "mode", "origin"]);
  });

  it("writes one line a minute for each origin and carries the count", () => {
    const watching = policy("watch");
    for (let i = 0; i < 100; i += 1) watching.admits("https://other.example");
    expect(lines.map(line => line.count)).toEqual([1]);
    time = 60_000;
    watching.admits("https://other.example");
    expect(lines.map(line => line.count)).toEqual([1, 100]);
  });

  it("keeps a bounded number of origins and puts the rest together", () => {
    const watching = policy("watch");
    for (let i = 0; i < 500; i += 1) watching.admits(`https://p${i}.example`);
    expect(lines.length).toBeLessThanOrEqual(51);
    expect(lines.at(-1)?.origin).toBe("others");
  });
});
