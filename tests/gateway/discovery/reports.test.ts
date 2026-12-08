import { Hono } from "hono";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compareReports, ReportCompareSchema, ReportSnapshotSchema, ReportVersionListSchema, type ReportSnapshot } from "../../../packages/contracts/src/discovery/index.js";
import { renderTextPdf } from "../../../packages/gateway/src/discovery/pdf/text-pdf.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, req, staticGate } from "./helpers.js";

/** Every xref entry must point at "<n> 0 obj", and startxref at "xref". */
function checkPdf(bytes: Buffer): { pages: number; text: string } {
  const s = bytes.toString("latin1");
  expect(s.startsWith("%PDF-1.4\n")).toBe(true);
  expect(s.trimEnd().endsWith("%%EOF")).toBe(true);
  const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(s)![1]);
  expect(s.slice(startxref, startxref + 4)).toBe("xref");
  const entries = s.slice(startxref).split("\n").filter((l) => / 00000 n $/.test(l)).map((l) => Number(l.slice(0, 10)));
  entries.forEach((offset, i) => expect(s.slice(offset, offset + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
  return { pages: Number(/\/Type \/Pages \/Count (\d+)/.exec(s)![1]), text: s };
}

describe("versioned reports (D4, R32)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let pid: string;

  beforeEach(async () => {
    handle = await createTestDb();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0 });
    app = new Hono().route("/api/discovery", runtime.routes);
    pid = (await runtime.programmes!.create("owner_1", { title: "Finance ops", teams: ["Finance"], weeks: 4 })).programme.id;
  });
  afterEach(async () => { await runtime.close(); await handle.destroy(); });
  const call = (path: string, init: Parameters<typeof req>[1] = {}) => app.request(req(`/api/discovery/programmes/${pid}${path}`, init));

  it("creates numbered snapshots that never change, even at the database", async () => {
    const v1 = ReportSnapshotSchema.parse(await (await call("/reports", { method: "POST", body: {} })).json());
    expect(v1).toMatchObject({ version: 1, title: "Finance ops", participants: 0, maturity: null });
    await runtime.programmes!.update(pid, { baseRevision: Number((await runtime.programmes!.getRow(pid)).revision), title: "Renamed" });
    expect(ReportSnapshotSchema.parse(await (await call("/reports/1")).json()).title).toBe("Finance ops");
    await expect(sql`UPDATE discovery_reports SET participants = 9`.execute(handle.db)).rejects.toThrow(/immutable/);
    const list = ReportVersionListSchema.parse(await (await call("/reports")).json());
    expect(list.items.map((i) => i.version)).toEqual([1]);
  });

  it("gives concurrent creates distinct versions", async () => {
    const results = await Promise.all([1, 2, 3].map(() => call("/reports", { method: "POST", body: {} })));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    const versions = await Promise.all(results.map(async (r) => (await r.json()).version));
    expect(versions.sort()).toEqual([1, 2, 3]);
  });

  it("is for organisation members only: participants get 403, members read, only admins create", async () => {
    await call("/reports", { method: "POST", body: {} });
    expect((await call("/reports/1", { actor: "member:participant:abc" })).status).toBe(403);
    expect((await call("/reports/1/pdf", { actor: "member:participant:abc" })).status).toBe(403);
    expect((await call("/reports/1", { actor: "member" })).status).toBe(200);
    expect((await call("/reports", { method: "POST", actor: "member", body: {} })).status).toBe(403);
    expect((await call("/reports/99")).status).toBe(404);
    expect((await call("/reports/abc")).status).toBe(400);
  });

  it("compares with the previous version", async () => {
    await call("/reports", { method: "POST", body: {} });
    await call("/reports", { method: "POST", body: {} });
    const diff = ReportCompareSchema.parse(await (await call("/reports/2/compare")).json());
    expect(diff.previous).toBe(1);
    expect(ReportCompareSchema.parse(await (await call("/reports/1/compare")).json()).previous).toBeNull();
    const base = ReportSnapshotSchema.parse(await (await call("/reports/1")).json());
    const next: ReportSnapshot = { ...base, version: 2, participants: 3, summary: { ...base.summary, keyFindings: [{ key: "k", statement: "Invoices arrive by email", mentions: 3 }] } };
    expect(compareReports(next, base)).toMatchObject({ changes: [{ label: "Participants", before: "0", after: "3" }], newFindings: ["Invoices arrive by email"], droppedFindings: [] });
  });

  it("downloads a valid PDF with the Sections outline", async () => {
    await call("/reports", { method: "POST", body: {} });
    const res = await call("/reports/1/pdf");
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toContain("discovery-report-v1.pdf");
    const { pages, text } = checkPdf(Buffer.from(await res.arrayBuffer()));
    expect(pages).toBe(1);
    for (const heading of ["Summary", "Maturity", "Next steps", "Finance ops"]) expect(text).toContain(`(${heading}) Tj`);
  });

  it("wraps, paginates, escapes and caps the PDF", () => {
    const long = Array.from({ length: 400 }, (_, i) => ({ kind: "li" as const, text: `Line ${i} (with parens) and a backslash \\ and an em dash — ok` }));
    const { pages, text } = checkPdf(renderTextPdf(long, "T"));
    expect(pages).toBeGreaterThan(5);
    expect(text).toContain("\\(with parens\\)");
    expect(text).toContain("\\\\");
    expect(text).toContain("\x97");
    expect(checkPdf(renderTextPdf(Array.from({ length: 2_000 }, () => ({ kind: "p" as const, text: "x ".repeat(500) })), "T")).pages).toBe(50);
  });
});
