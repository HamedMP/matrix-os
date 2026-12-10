import { describe, expect, it } from "vitest";
import { BillingStatusSchema, PluginSchema } from "./rest-api";
import { cardLine, computerVersion, invoiceViews, planView, pluginLine, renameSoul, skinsFromViews, soulName, soulPreview, viewLine, viewTag } from "./rest-model";

describe("views (21.2)", () => {
  const view = (over: Partial<Parameters<typeof viewLine>[0]> = {}) => ({ tier: "sandboxed" as const, publisher: "nima-dev", publisherVerified: false, version: "1.1", permissions: [1, 2, 3, 4, 5], state: "ready", ...over });
  it("labels tiers as Figma does", () => {
    expect(viewTag(view({ tier: "builtin" })).label).toBe("Built-in");
    expect(viewTag(view({ tier: "first_party" })).label).toBe("First-party");
    expect(viewTag(view()).label).toBe("Sandboxed");
    expect(viewTag(view({ state: "killed" })).tone).toBe("failed");
  });
  it("lines: publisher, version and permission count", () => {
    expect(viewLine(view())).toBe("nima-dev · v1.1 · 5 permissions");
    expect(viewLine(view({ tier: "first_party", publisher: "Matrix", publisherVerified: true, version: "1.2", permissions: [] }))).toBe("Matrix · v1.2 · up to date");
    expect(viewLine(view({ tier: "builtin" }))).toBe("Built-in");
  });
});

describe("appearance skins (3g.13)", () => {
  it("takes skins and sandboxed layouts from views.list, never built-ins or killed views", () => {
    const base = { description: "d", enabled: true, state: "ready" };
    const skins = skinsFromViews([
      { ...base, id: "studio", title: "Studio", tier: "builtin", skin: false },
      { ...base, id: "view:matrix.xp-classic", title: "XP Classic", tier: "first_party", skin: true },
      { ...base, id: "view:matrix.win11", title: "Win11", tier: "first_party", skin: true },
      { ...base, id: "view:nima.agents", title: "Agents-first", tier: "sandboxed", skin: false },
      { ...base, id: "view:x.bad", title: "Bad", tier: "sandboxed", skin: true, state: "killed" },
    ]);
    expect(skins.map((skin) => [skin.name, skin.kind, skin.sandboxed])).toEqual([["XP Classic", "xp", false], ["Win11", "win11", false], ["Agents-first", "agents-first", true]]);
  });
});

describe("plugins (17.6)", () => {
  it("reads a real /api/plugins row: origin, version and what it adds", () => {
    const plugin = PluginSchema.parse({
      id: "example-channel", name: "Example Channel", version: "0.1.0", description: "Skeleton", origin: "workspace", status: "loaded",
      contributions: { tools: 0, hooks: 0, channels: 1, routes: 0, services: 0, skills: 2 },
    });
    expect(pluginLine(plugin)).toBe("Workspace · v0.1.0 · 1 channel, 2 skills");
    expect(pluginLine(PluginSchema.parse({ id: "x", name: "X", version: "1", origin: "bundled", status: "loaded", description: "Does X", contributions: {} }))).toBe("Bundled · v1 · Does X");
  });
});

describe("system versions (3g.18)", () => {
  it("offers an update only when the check names a newer release", () => {
    const view = computerVersion({ version: "2026.12.05-2277" }, { updateAvailable: true, latest: { version: "2026.12.07-2291" } }, "stable");
    expect(view).toMatchObject({ installed: "2026.12.05-2277", available: "2026.12.07-2291", state: "available" });
  });

  it("a failed check is 'unknown', never 'up to date'", () => {
    const view = computerVersion({ version: "0.9.0" }, { updateAvailable: false, latest: null, error: "Update check failed" }, "stable");
    expect(view.state).toBe("unknown");
    expect(computerVersion({ version: "0.9.0" }, null, "stable").state).toBe("unknown");
    expect(computerVersion({ version: "0.9.0" }, { updateAvailable: false, latest: { version: "0.9.0" } }, "stable").state).toBe("latest");
  });
});

describe("soul.md name (3g.14)", () => {
  it("reads frontmatter name first, then the heading", () => {
    expect(soulName("---\nname: Matrix\n---\n# Soul\nhi")).toBe("Matrix");
    expect(soulName("# Soul\n\nYou're not a chatbot.")).toBe("Soul");
    expect(soulName("plain")).toBeNull();
  });

  it("renames frontmatter, then heading, else adds a heading; never touches the rest", () => {
    expect(renameSoul("---\nname: A\ntagline: t\n---\nbody", "Neo")).toBe("---\nname: Neo\ntagline: t\n---\nbody");
    expect(renameSoul("# Soul\n\nBe brief.", "Neo")).toBe("# Neo\n\nBe brief.");
    expect(renameSoul("Be brief.", "Neo\nX")).toBe("# Neo X\n\nBe brief.");
    expect(renameSoul("# Soul", "   ")).toBe("# Soul");
  });

  it("previews the first paragraph after the heading", () => {
    expect(soulPreview("---\nname: A\n---\n# Soul\n\nYou are   Matrix.\nBe direct.\n\nMore.")).toBe("You are Matrix. Be direct.");
    // The default home template's soul.md opens with an italic line.
    expect(soulPreview("# Soul\n\n_You're not a chatbot. You're becoming someone._\n")).toBe("You're not a chatbot. You're becoming someone.");
    expect(soulPreview("# S\n\nBe **brief**, use `pnpm` and [docs](https://x.y). snake_case_name stays.")).toBe("Be brief, use pnpm and docs. snake_case_name stays.");
  });
});

describe("billing, read-only (3g.16)", () => {
  /** Through the page's boundary schema, with the extra fields a real `/billing/status` carries. */
  const status = (over: Record<string, unknown> = {}) => BillingStatusSchema.parse({
    access: { runtimeProxyAllowed: true, reason: "active" },
    trialOffer: { eligible: false, durationDays: 7 },
    entitlement: {
      source: "stripe", planSlug: "matrix_builder", status: "active", portalAvailable: true, billingInterval: "monthly",
      recurringPrice: { unitAmountMinor: 10000, currency: "usd", interval: "monthly", intervalCount: 1, quantity: 1 }, runtimePlacement: null,
      trialEndsAt: null, gracePeriodEndsAt: null, maxRuntimeSlots: 1, updatedAt: "2026-12-01T00:00:00.000Z", ...over,
    },
  });

  it("draws the Figma plan line from the entitlement and renewal", () => {
    const view = planView(status(), { renewsAt: "2027-01-07T12:00:00.000Z", paymentMethod: null, invoices: [], nextCursor: null });
    expect(view).toMatchObject({ label: "Builder", pill: { label: "Current" }, canManage: true });
    expect(view!.line).toBe("$100 / month · Main computer · renews Jan 7");
  });

  it("past due is not 'Current'; no entitlement draws nothing", () => {
    expect(planView(status({ status: "past_due" }), null)!.pill.label).toBe("Payment due");
    expect(planView(BillingStatusSchema.parse({ access: { reason: "no_entitlement" }, entitlement: null }), null)).toBeNull();
  });

  it("card and invoices never show more than the last four digits", () => {
    const details = {
      renewsAt: null, nextCursor: null,
      paymentMethod: { brand: "visa", last4: "4242", expMonth: 8, expYear: 2028 },
      invoices: [{ id: "in_1", createdAt: "2026-12-07T10:00:00.000Z", amountMinor: 1900, currency: "usd", status: "paid" as const, description: "Builder", pdfUrl: null }],
    };
    expect(cardLine(details)).toEqual({ title: "Visa •••• 4242", sub: "Expires 08/28" });
    expect(invoiceViews(details)[0]).toMatchObject({ date: "Dec 7, 2026", line: "$19.00 · Builder", status: { label: "Paid" } });
  });
});
