import { z } from "zod/v4";
import { lookupMatrixFlag, parseMatrixFlagsList } from "@matrix-os/contracts/studio";
import { studioV2FlagChain, type StudioV2Flag } from "@matrix-os/contracts/public-api";
import {
  BRAIN_ASK_MAX_SNIPPETS, BRAIN_ASK_SNIPPET_MAX_CHARS, BRAIN_ASK_TIMEOUT_MS, BrainAskStatusSchema, BrainNotePathSchema,
  type BrainAskResult, type BrainAskSource,
} from "@matrix-os/contracts/brain";
import type { BrainClient } from "../brain/brain-client.js";

/** Research's program flag, nested under `studio_v2_office` (public-api/flags.ts). */
export const RESEARCH_FLAG = "studio_v2_research" satisfies StudioV2Flag;
/** Turns the seeded fixture client on, until WS-7's brain.ask is wired. Nested under Research. */
export const RESEARCH_FIXTURE_FLAG = "studio_v2_research_fixture" satisfies StudioV2Flag;
/** Research, then each ancestor up to `studio_v2`: every one must be on. */
export const RESEARCH_FLAG_CHAIN: readonly StudioV2Flag[] = studioV2FlagChain(RESEARCH_FLAG);
export const RESEARCH_BUILTIN_PATH = "__research__";
/**
 * WS-7's client allows an ask 40 s on the wire (`ASK_TIMEOUT_MS` in packages/ui/src/brain/brain-client.ts,
 * not exported): the gateway's 30 s `BRAIN_ASK_TIMEOUT_MS` plus retrieval and latency. Mirror it here.
 * swarm-stub: import WS-7's constant once brain-client exports it.
 */
const WS7_ASK_TRANSPORT_MS = BRAIN_ASK_TIMEOUT_MS + 10_000;
/**
 * Research's own last-resort deadline sits past WS-7's transport, so the server's `timed_out` result, a
 * late answer, or the transport's own error always arrives first.
 */
export const RESEARCH_DEADLINE_MS = WS7_ASK_TRANSPORT_MS + 5_000;

export const RESEARCH_LIMITS = {
  questionChars: 2000,
  answerChars: 8000,
  topicChars: 60,
  chipChars: 40,
  searchedKinds: 8,
} as const;

/*
 * swarm-stub: BrainAskResult from WS-7 fd23a785b6. The base contract (`@matrix-os/contracts/brain`) still
 * types sources as note | app and leaves ids and titles unbounded; this mirror adds WS-7's email and
 * calendar types and caps every string. Re-point at BrainAskResultSchema once fd23a785b6 lands.
 */
const SourceSchema = z.object({
  n: z.number().int().positive().max(999),
  itemId: z.string().min(1).max(256),
  type: z.enum(["note", "app", "email", "calendar"]),
  title: z.string().min(1).max(300),
  path: BrainNotePathSchema.nullable(),
  appSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).optional(),
  appLabel: z.string().max(80).optional(),
  excerpt: z.string().max(BRAIN_ASK_SNIPPET_MAX_CHARS),
  occurredAt: z.iso.datetime(),
});

const SearchedSchema = z.record(z.string().max(32), z.number().int().nonnegative());

const ResultSchema = z.object({
  status: BrainAskStatusSchema,
  answer: z.string().max(RESEARCH_LIMITS.answerChars).nullable(),
  cited: z.array(z.number().int().positive()).max(BRAIN_ASK_MAX_SNIPPETS),
  sources: z.array(SourceSchema).max(BRAIN_ASK_MAX_SNIPPETS),
  scope: z.object({ searched: SearchedSchema, droppedGoogle: z.number().int().nonnegative() }),
  route: z.object({ label: z.string().min(1).max(120) }).nullable(),
  durationMs: z.number().nonnegative().max(3_600_000),
}).refine((result) => result.status !== "answered" || Boolean(result.answer?.trim()), "answered needs an answer");

const RetrievalSchema = z.object({ sources: z.array(SourceSchema).max(BRAIN_ASK_MAX_SNIPPETS), searched: SearchedSchema });

export type ResearchResult = z.infer<typeof ResultSchema>;
export type ResearchSource = ResearchResult["sources"][number];
export type ResearchStatus = ResearchResult["status"];
export type ResearchRetrieval = z.infer<typeof RetrievalSchema>;

/** Live sources use their type's neutral glyph; brand marks (`gmail`, `jira`, `notion`) come only from the seeded fixture. */
export type ResearchIconKind = ResearchSource["type"] | "org_drive" | "gmail" | "jira" | "notion";

/**
 * Fixture-only presentation: the Figma connector rows (Org drive, Mail, Jira, Notion), chip labels and
 * topic have no live counterpart in WS-7's contract, so only the seeded fixture supplies them.
 */
export interface ResearchPresentation {
  topic?(question: string): string | null;
  source?(source: ResearchSource): { origin: string; icon: ResearchIconKind; chip?: string } | null;
}

/** WS-7's Brain client: POST /api/brain/ask/sources (retrieval only), then POST /api/brain/ask. */
export type ResearchClient = Pick<BrainClient, "ask" | "askSources">;

export type ResearchErrorCode = "invalid";
export class ResearchError extends Error {
  constructor(readonly code: ResearchErrorCode) {
    super(`research_${code}`);
    this.name = "ResearchError";
  }
}

/** Bounded parse of a bridge result. Only `answered` keeps its answer; `cited` keeps numbers that name a source. */
export function parseResearchResult(raw: unknown): ResearchResult {
  const parsed = ResultSchema.safeParse(raw);
  if (!parsed.success) throw new ResearchError("invalid");
  const result = parsed.data;
  const numbers = new Set(result.sources.map((source) => source.n));
  return {
    ...result,
    answer: result.status === "answered" ? result.answer : null,
    cited: [...new Set(result.cited)].filter((n) => numbers.has(n)),
  };
}

/** Bounded parse of `askSources`; null when the bridge returns anything else. */
export function parseResearchRetrieval(raw: unknown): ResearchRetrieval | null {
  const parsed = RetrievalSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * Resolves inline `[n]` markers against the answer's own sources: resolved markers leave the prose and
 * become chips in first-use order; a marker that names no source stays as text.
 */
export function resolveCitations(answer: string, sources: readonly ResearchSource[]): { text: string; chips: ResearchSource[] } {
  const byNumber = new Map(sources.map((source) => [source.n, source]));
  const chips: ResearchSource[] = [];
  const text = answer.replace(/\s*\[(\d{1,3})\]/g, (marker, digits: string) => {
    const source = byNumber.get(Number(digits));
    if (!source) return marker;
    if (!chips.includes(source)) chips.push(source);
    return "";
  });
  return { text: text.trim(), chips };
}

const SHORT_DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export function citationLabel(source: ResearchSource, presentation?: ResearchPresentation): string {
  const seeded = presentation?.source?.(source)?.chip;
  if (seeded) return seeded;
  if (source.type === "email") return `Email · ${SHORT_DATE.format(new Date(source.occurredAt))}`;
  if (source.type === "calendar") return `Event · ${SHORT_DATE.format(new Date(source.occurredAt))}`;
  return clip(source.title, RESEARCH_LIMITS.chipChars);
}

const ORIGIN: Record<ResearchSource["type"], string> = { note: "Note", app: "App", email: "Mail", calendar: "Calendar" };

export function sourceOrigin(source: ResearchSource, presentation?: ResearchPresentation): { origin: string; icon: ResearchIconKind } {
  const seeded = presentation?.source?.(source);
  if (seeded) return seeded;
  return { origin: source.type === "app" && source.appLabel ? source.appLabel : ORIGIN[source.type], icon: source.type };
}

/** "Opus 5 · 14s"; null when no model was called. */
export function formatResearchMeta(route: ResearchResult["route"], durationMs: number): string | null {
  if (!route) return null;
  const took = durationMs < 1000 ? `${Math.round(durationMs)} ms` : `${Math.round(durationMs / 1000)}s`;
  return `${route.label} · ${took}`;
}

const KIND_NOUNS: Record<string, [string, string]> = {
  note: ["note", "notes"], email: ["email", "emails"], calendar: ["event", "events"], app: ["app item", "app items"],
};

/** "312 notes searched" from `scope.searched` (today WS-7 reports only `{ note }`). */
export function searchedSummary(searched: Record<string, number>): string | null {
  const parts = Object.entries(searched).slice(0, RESEARCH_LIMITS.searchedKinds).map(([kind, count]) => {
    const plain = kind.replace(/[^a-z0-9 _-]/gi, "");
    const [one, many] = KIND_NOUNS[kind] ?? [plain, plain];
    return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
  });
  if (parts.length === 0) return null;
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `${list} searched`;
}

export function droppedGoogleNote(dropped: number, route: ResearchResult["route"]): string | null {
  if (dropped <= 0) return null;
  return `${dropped} Google ${dropped === 1 ? "snippet was" : "snippets were"} not sent to ${route?.label ?? "the model"}.`;
}

/** The tab's topic: the seeded one, else the question's first four words. */
export function researchTopic(question: string, presentation?: ResearchPresentation): string {
  const seeded = presentation?.topic?.(question);
  if (seeded) return clip(seeded, RESEARCH_LIMITS.topicChars);
  return clip(question.trim().split(/\s+/).slice(0, 4).join(" "), RESEARCH_LIMITS.topicChars);
}

export function researchTabTitle(topic: string): string {
  return topic ? `Research · ${topic}` : "Research";
}

/**
 * swarm-stub: brain.ask from WS-7 (t1j1). Until it is wired, Research registers only under the explicit
 * fixture flag, or in a dev build whose MATRIX_FLAGS list turns studio_v2_research on. A `-name` on any
 * flag in Research's chain (studio_v2, studio_v2_office, studio_v2_research) keeps it off.
 */
export function researchFixtureAvailable(rawFlags: string | undefined | null, dev: boolean): boolean {
  const flags = parseMatrixFlagsList(rawFlags);
  if (RESEARCH_FLAG_CHAIN.some((flag) => flags.get(flag) === false)) return false;
  if (flags.get(RESEARCH_FIXTURE_FLAG) === true) return true;
  return dev && lookupMatrixFlag(flags, RESEARCH_FLAG, false);
}

export const RESEARCH_FIXTURE_QUESTION = "What did we promise Acme about uptime, across contracts, emails and tickets?";

/** Figma 38.7 Research `3152:107560`, as a BrainAskResult. The connector rows exist only in this seed. */
export const RESEARCH_FIXTURE_RESULT: ResearchResult = {
  status: "answered",
  answer: "Across 3 sources: the MSA v4 (§7) promises 99.9% monthly uptime with service credits [1]; a Sep email from Rosa asked for 99.95%, which we declined [2]; ticket OPS-188 tracks two outages in Nov (total 41 min, within SLA) [3].",
  cited: [1, 2, 3],
  sources: [
    { n: 1, itemId: "fixture-acme-msa", type: "app", title: "Acme-MSA-v4.docx", path: null, excerpt: "§7 Availability: 99.9% monthly uptime; service credits apply below it.", occurredAt: "2026-06-02T09:00:00.000Z" },
    { n: 2, itemId: "fixture-rosa-mail", type: "email", title: "12 emails with Rosa", path: null, excerpt: "Could we move the target to 99.95%?", occurredAt: "2026-09-14T15:20:00.000Z" },
    { n: 3, itemId: "fixture-ops-188", type: "app", title: "OPS-188, OPS-190", path: null, excerpt: "Two outages in November, 41 minutes in total.", occurredAt: "2026-11-21T08:00:00.000Z" },
    { n: 4, itemId: "fixture-uptime-policy", type: "app", title: "Uptime policy", path: null, excerpt: "Customer uptime commitments and how credits are computed.", occurredAt: "2026-03-10T12:00:00.000Z" },
  ],
  scope: { searched: {}, droppedGoogle: 0 },
  route: { label: "Opus 5" },
  durationMs: 14_000,
};

const FIGMA_ROWS: Record<string, { origin: string; icon: ResearchIconKind; chip?: string }> = {
  "fixture-acme-msa": { origin: "Org drive", icon: "org_drive", chip: "MSA v4 §7" },
  "fixture-rosa-mail": { origin: "Mail", icon: "gmail", chip: "Email · Sep 14" },
  "fixture-ops-188": { origin: "Jira", icon: "jira", chip: "OPS-188" },
  "fixture-uptime-policy": { origin: "Notion", icon: "notion" },
};

/** Fixture-only seed for the Figma connector rows, chip labels and the "Acme uptime" topic. */
export const RESEARCH_FIGMA_PRESENTATION: ResearchPresentation = {
  topic: (question) => (question === RESEARCH_FIXTURE_QUESTION ? "Acme uptime" : null),
  source: (source) => FIGMA_ROWS[source.itemId] ?? null,
};

function after<T>(delayMs: number, value: () => T): Promise<T> {
  return new Promise((resolve) => { setTimeout(() => resolve(value()), delayMs); });
}

/**
 * swarm-stub: brain.ask from WS-7 (t1j1). Answers every question with the seeded Figma result: sources
 * first, the answer a little later, like WS-7's two calls. The seed carries WS-7 head's `email` type,
 * which the base BrainAskResult type does not list yet, hence the casts.
 */
export function createFixtureResearchClient(options: { delayMs?: number } = {}): ResearchClient {
  const delayMs = options.delayMs ?? 600;
  return {
    askSources: () => after(delayMs / 3, () => ({
      sources: structuredClone(RESEARCH_FIXTURE_RESULT.sources) as unknown as BrainAskSource[],
      searched: { ...RESEARCH_FIXTURE_RESULT.scope.searched },
    })),
    ask: () => after(delayMs, () => structuredClone(RESEARCH_FIXTURE_RESULT) as unknown as BrainAskResult),
  };
}
