import { describe, expect, it } from "vitest";
import {
  OfficeAnchorSchema, OfficeBridgeRequestSchema, OfficeHomeListRequestSchema, OfficeHomeListResponseSchema, OfficeHomeTouchRequestSchema,
  OfficeHomeBridgeError, createOfficeHomeClient, officeHomeErrorBody,
  OFFICE_HOME_ERROR_CODES, OFFICE_HOME_ERROR_STATUS, OFFICE_HOME_MAX_PINNED, OFFICE_HOME_MAX_ROWS, OfficeHomeErrorBodySchema, officeHomeErrorCodeForStatus,
} from "../../packages/contracts/src/office-home";

describe("office home contract", () => {
  // Fault: a page limit that is not capped lets one call return the whole table.
  it("rejects a list limit above 50", () => {
    expect(OfficeHomeListRequestSchema.safeParse({ app: "docs", view: "recent", limit: 51 }).success).toBe(false);
    expect(OfficeHomeListRequestSchema.parse({ app: "docs", view: "recent" }).limit).toBe(24);
  });

  // Fault: a malformed cell ref reaches the engine as an anchor.
  it("rejects bad cell refs and accepts real ones", () => {
    const cell = (ref: string) => OfficeAnchorSchema.safeParse({ kind: "cell", sheet: "Model", ref, label: "Assumptions, B3" }).success;
    expect(cell("B3")).toBe(true);
    expect(cell("XFD1048576")).toBe(true);
    for (const bad of ["b3", "B0", "B", "3", "ABCD1", "B3:C4"]) expect(cell(bad)).toBe(false);
  });

  // Fault: unknown keys (an app naming another app) pass through strict schemas.
  it("rejects unknown keys", () => {
    expect(OfficeHomeListRequestSchema.safeParse({ app: "docs", view: "recent", owner: "x" }).success).toBe(false);
    expect(OfficeBridgeRequestSchema.safeParse({ app: "docs", input: { kind: "home.list", view: "recent", app: "sheets" } }).success).toBe(false);
    expect(OfficeBridgeRequestSchema.safeParse({ app: "mail", input: { kind: "home.list", view: "recent" } }).success).toBe(false);
  });

  // Fault: the hosts drop or refuse the touch intent, so a save or an anchor update reaches the gateway as an open.
  it("carries a touch intent, defaults it to open, and refuses an unknown one", () => {
    const anchor = { kind: "paragraph", index: 3, label: "Intro, paragraph 3" };
    expect(OfficeHomeTouchRequestSchema.parse({ app: "docs", path: "docs/a.docx", edited: false })).toMatchObject({ intent: "open", edited: false });
    expect(OfficeHomeTouchRequestSchema.parse({ app: "docs", path: "docs/a.docx", intent: "save" })).toMatchObject({ intent: "save", edited: false });
    expect(OfficeHomeTouchRequestSchema.safeParse({ app: "docs", path: "docs/a.docx", intent: "reorder" }).success).toBe(false);
    for (const intent of ["open", "anchor", "save"]) {
      const parsed = OfficeBridgeRequestSchema.safeParse({ app: "docs", input: { kind: "home.touch", path: "docs/a.docx", anchor, intent } });
      expect(parsed.success && parsed.data.input).toMatchObject({ kind: "home.touch", intent });
    }
    expect(OfficeBridgeRequestSchema.safeParse({ app: "docs", input: { kind: "home.touch", path: "docs/a.docx", intent: "reorder" } }).success).toBe(false);
  });

  // Fault: the pin limit shares a status with another code, so a host that only sees the status reports "changed elsewhere".
  it("gives every error code its own status, and the pin limit its own code", () => {
    expect(OFFICE_HOME_ERROR_STATUS.limit).toBe(422);
    for (const code of OFFICE_HOME_ERROR_CODES) expect(officeHomeErrorCodeForStatus(OFFICE_HOME_ERROR_STATUS[code])).toBe(code);
    expect(OfficeHomeErrorBodySchema.safeParse(officeHomeErrorBody("limit")).success).toBe(true);
    expect(OFFICE_HOME_MAX_PINNED).toBeLessThan(OFFICE_HOME_MAX_ROWS);
  });

  // Fault: an unknown count rendered as 0 (vacuous success).
  it("keeps unknown counts as null", () => {
    const reply = OfficeHomeListResponseSchema.parse({ items: [], nextCursor: null, counts: { pinned: 0, shared: null, org: null, trash: null }, pinsVersion: "0:0", asOf: "2026-12-08T01:00:00.000Z" });
    expect(reply.counts.shared).toBeNull();
  });

  // Fault (Codex r9 P1 5): a list page carries nothing that says the pinned list changed between pages.
  it("requires a bounded pinsVersion on every list reply", () => {
    const page = { items: [], nextCursor: null, counts: { pinned: 0, shared: null, org: null, trash: null }, asOf: "2026-12-08T01:00:00.000Z" };
    expect(OfficeHomeListResponseSchema.safeParse(page).success).toBe(false);
    for (const bad of ["", "x".repeat(65), 3, null]) expect(OfficeHomeListResponseSchema.safeParse({ ...page, pinsVersion: bad }).success).toBe(false);
    expect(OfficeHomeListResponseSchema.parse({ ...page, pinsVersion: "2:-7412903318826112345" }).pinsVersion).toBe("2:-7412903318826112345");
  });
});

describe("createOfficeHomeClient", () => {
  // Fault: an error body is handed to the app as data.
  it("throws the mapped error for an error body", async () => {
    const client = createOfficeHomeClient(async () => officeHomeErrorBody("conflict"));
    await expect(client.pin({ id: "4f9f0a0e-4a8c-4a39-9d4c-0b1c1d1e1f10", pinned: true, baseRevision: 1 })).rejects.toMatchObject({ name: "OfficeHomeBridgeError", code: "conflict" });
  });

  // Fault: a malformed reply reaches the app.
  it("refuses a reply that does not match the kind's schema", async () => {
    const client = createOfficeHomeClient(async () => ({ items: "nope" }));
    await expect(client.list({ view: "recent" })).rejects.toBeInstanceOf(OfficeHomeBridgeError);
  });

  // Fault: the typed client strips the intent before the host sees it.
  it("sends the touch intent to the host", async () => {
    const sent: unknown[] = [];
    const client = createOfficeHomeClient(async (input) => { sent.push(input); return officeHomeErrorBody("not_found"); });
    await expect(client.touch({ path: "docs/a.docx", intent: "anchor", anchor: { kind: "paragraph", index: 1, label: "Intro" } })).rejects.toMatchObject({ code: "not_found" });
    expect(sent).toEqual([{ kind: "home.touch", path: "docs/a.docx", intent: "anchor", anchor: { kind: "paragraph", index: 1, label: "Intro" } }]);
  });

  // Fault: a bad input is sent instead of being refused locally.
  it("refuses a bad input without calling the host", async () => {
    let calls = 0;
    const client = createOfficeHomeClient(async () => { calls++; return {}; });
    await expect(client.touch({ path: "../etc/passwd", edited: false })).rejects.toMatchObject({ code: "invalid_request" });
    expect(calls).toBe(0);
  });
});
