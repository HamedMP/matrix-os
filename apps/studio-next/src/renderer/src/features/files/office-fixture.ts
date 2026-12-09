import type { OfficeHomeItem, OfficeHomeListResponse } from "@matrix-os/contracts/office-home";
import type { OfficeApp } from "./model";

/**
 * DESIGN FIXTURE (dev builds, `?fixture=figma` only): the Office home rows drawn in Figma H.1
 * (3166:134394) and H.2 (3166:134864), for pixel comparison. Never shown with live data.
 */
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const on = (month: number, day: number) => new Date(new Date().getFullYear(), month, day, 10).toISOString();
const lastMonday = () => {
  const now = new Date();
  const back = ((now.getDay() + 6) % 7) || 7;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, 10).toISOString();
};

let seq = 0;
function item(app: OfficeApp, name: string, source: OfficeHomeItem["source"], sourceLabel: string, at: string, extra: Partial<OfficeHomeItem> = {}): OfficeHomeItem {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    app, path: `${app === "docs" ? "Documents" : "Spreadsheets"}/${name}`, name, source, sourceLabel,
    lastOpenedAt: at, lastEditedAt: at, lastEditedBy: null, pinnedAt: null, anchor: null,
    revisionCount: null, trackChanges: null, state: "ok", revision: 1, ...extra,
  };
}

const DOCS: OfficeHomeItem[] = [
  item("docs", "contract.docx", "matrix_home", "Matrix home", ago(2 * HOUR), { pinnedAt: ago(HOUR), revisionCount: 1, trackChanges: true, anchor: { kind: "paragraph", index: 6, label: "Background, paragraph 7" } }),
  item("docs", "Pricing proposal.docx", "org_drive", "Org drive", ago(26 * HOUR), { pinnedAt: ago(HOUR) }),
  item("docs", "Board memo.docx", "drive", "Drive", lastMonday(), { pinnedAt: ago(HOUR) }),
  item("docs", "Offer letter.docx", "this_computer", "This computer", on(11, 2)),
  item("docs", "Onboarding.docx", "shared", "Shared by Yuhan", on(10, 30)),
];

const SHEETS: OfficeHomeItem[] = [
  item("sheets", "model.xlsx", "matrix_home", "Matrix home", ago(2 * HOUR), { pinnedAt: ago(HOUR), anchor: { kind: "cell", sheet: "Assumptions", ref: "B3", label: "Assumptions, B3" } }),
  item("sheets", "Q4 budget.xlsx", "org_drive", "Org drive", ago(26 * HOUR), { pinnedAt: ago(HOUR) }),
  item("sheets", "Seat vs usage.xlsx", "drive", "Drive", lastMonday(), { pinnedAt: ago(HOUR) }),
  item("sheets", "Hiring plan.xlsx", "shared", "Shared by Nima", on(11, 1)),
  item("sheets", "Expenses.csv", "this_computer", "This computer", on(10, 29)),
];

export function officeFixture(app: OfficeApp, view: "recent" | "pinned" | "shared" | "org" | "trash"): OfficeHomeListResponse {
  const all = app === "docs" ? DOCS : SHEETS;
  const items = view === "pinned" ? all.filter((row) => row.pinnedAt) : view === "recent" ? all : view === "shared" ? all.filter((row) => row.source === "shared") : view === "org" ? all.filter((row) => row.source === "org_drive") : [];
  return { items, nextCursor: null, counts: { pinned: 3, shared: 4, org: 12, trash: 0 }, pinsVersion: "fixture", asOf: new Date().toISOString() };
}

/** Figma H.1/H.2 sheet meta for the Continue card ("3 sheets", "Assistant: 1 suggestion"). */
export const FIXTURE_SHEET_PILLS = ["3 sheets", "Assistant: 1 suggestion"] as const;
