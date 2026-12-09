import { z } from "zod/v4";
import { lookupMatrixFlag, parseMatrixFlagsList } from "@matrix-os/contracts/studio";

/** Research's own flag; the Studio host hides every entry whose flag resolves off (R7). */
export const RESEARCH_FLAG = "studio_v2_research";
/** Turns the fixture client on in any build, until WS-7's brain.ask lands. */
export const RESEARCH_FIXTURE_FLAG = "studio_v2_research_fixture";
export const RESEARCH_BUILTIN_PATH = "__research__";
export const RESEARCH_DEADLINE_MS = 60_000;

export const RESEARCH_LIMITS = {
  queryChars: 2000,
  answerChars: 20_000,
  topicChars: 60,
  labelChars: 80,
  titleChars: 160,
  modelChars: 64,
  citations: 32,
  sources: 32,
  maxDurationMs: 3_600_000,
} as const;

export const RESEARCH_ORIGINS = ["org_drive", "mail", "jira", "notion", "files", "other"] as const;
export type ResearchOrigin = (typeof RESEARCH_ORIGINS)[number];

export const RESEARCH_ORIGIN_LABELS: Record<ResearchOrigin, string> = {
  org_drive: "Org drive", mail: "Mail", jira: "Jira", notion: "Notion", files: "Files", other: "Other",
};

const Id = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

const ResearchAnswerSchema = z.object({
  answer: z.string().min(1).max(RESEARCH_LIMITS.answerChars),
  topic: z.string().min(1).max(RESEARCH_LIMITS.topicChars).optional(),
  citations: z.array(z.object({ id: Id, label: z.string().min(1).max(RESEARCH_LIMITS.labelChars), sourceId: Id })).max(RESEARCH_LIMITS.citations),
  sources: z.array(z.object({
    id: Id,
    title: z.string().min(1).max(RESEARCH_LIMITS.titleChars),
    origin: z.enum(RESEARCH_ORIGINS),
    count: z.number().int().min(0).max(1_000_000).optional(),
  })).max(RESEARCH_LIMITS.sources),
  model: z.string().min(1).max(RESEARCH_LIMITS.modelChars),
  durationMs: z.number().int().min(0).max(RESEARCH_LIMITS.maxDurationMs),
});

export type ResearchAnswer = z.infer<typeof ResearchAnswerSchema>;
export type ResearchSource = ResearchAnswer["sources"][number];
export type ResearchCitation = ResearchAnswer["citations"][number];

export interface ResearchAskInput { query: string; scope?: string }

/** What the Research tab needs from WS-7 (brain.ask over files, mail and connected knowledge). */
export interface ResearchClient {
  /** `researchAvailable`: false hides every Research entry point. */
  available(): boolean;
  ask(input: ResearchAskInput, signal?: AbortSignal): Promise<ResearchAnswer>;
}

export type ResearchErrorCode = "invalid" | "aborted";
export class ResearchError extends Error {
  constructor(readonly code: ResearchErrorCode) {
    super(`research_${code}`);
    this.name = "ResearchError";
  }
}

/** Bounded parse of a bridge answer; citations that point at no listed source are dropped. */
export function parseResearchAnswer(raw: unknown): ResearchAnswer {
  const parsed = ResearchAnswerSchema.safeParse(raw);
  if (!parsed.success) throw new ResearchError("invalid");
  const sourceIds = new Set(parsed.data.sources.map((source) => source.id));
  return { ...parsed.data, citations: parsed.data.citations.filter((citation) => sourceIds.has(citation.sourceId)) };
}

/** The tab's topic: the answer's own, else the question's first four words. */
export function researchTopic(answer: Pick<ResearchAnswer, "topic">, query: string): string {
  if (answer.topic) return answer.topic;
  return query.trim().split(/\s+/).slice(0, 4).join(" ").slice(0, RESEARCH_LIMITS.topicChars);
}

export function researchTabTitle(topic: string): string {
  return topic ? `Research · ${topic}` : "Research";
}

/** "Opus 5 · 14s" */
export function formatResearchMeta(answer: Pick<ResearchAnswer, "model" | "durationMs">): string {
  const seconds = Math.max(0, Math.round(answer.durationMs / 1000));
  return `${answer.model} · ${seconds}s`;
}

/**
 * swarm-stub: brain.ask from WS-7 (t1j1). Until it lands, Research is available only under the explicit
 * fixture flag, or in a dev build whose MATRIX_FLAGS list turns studio_v2_research on.
 */
export function researchFixtureAvailable(rawFlags: string | undefined | null, dev: boolean): boolean {
  const flags = parseMatrixFlagsList(rawFlags);
  if (flags.get(RESEARCH_FLAG) === false || flags.get("studio_v2") === false) return false;
  if (flags.get(RESEARCH_FIXTURE_FLAG) === true) return true;
  return dev && lookupMatrixFlag(flags, RESEARCH_FLAG, false);
}

export const RESEARCH_FIXTURE_QUESTION = "What did we promise Acme about uptime, across contracts, emails and tickets?";

/** Figma 38.7 Research `3152:107560`. */
export const RESEARCH_FIXTURE_ANSWER: ResearchAnswer = {
  answer: "Across 3 sources: the MSA v4 (§7) promises 99.9% monthly uptime with service credits; a Sep email from Rosa asked for 99.95%, which we declined; ticket OPS-188 tracks two outages in Nov (total 41 min, within SLA).",
  topic: "Acme uptime",
  citations: [
    { id: "c-msa", label: "MSA v4 §7", sourceId: "s-msa" },
    { id: "c-email", label: "Email · Sep 14", sourceId: "s-mail" },
    { id: "c-ops", label: "OPS-188", sourceId: "s-jira" },
  ],
  sources: [
    { id: "s-msa", title: "Acme-MSA-v4.docx", origin: "org_drive" },
    { id: "s-mail", title: "12 emails with Rosa", origin: "mail", count: 12 },
    { id: "s-jira", title: "OPS-188, OPS-190", origin: "jira", count: 2 },
    { id: "s-notion", title: "Uptime policy", origin: "notion" },
  ],
  model: "Opus 5",
  durationMs: 14_000,
};

/** swarm-stub: brain.ask from WS-7 (t1j1). Answers every question with the Figma fixture. */
export function createFixtureResearchClient(options: { available: boolean; delayMs?: number }): ResearchClient {
  const delayMs = options.delayMs ?? 600;
  return {
    available: () => options.available,
    ask(_input, signal) {
      return new Promise<ResearchAnswer>((resolve, reject) => {
        if (signal?.aborted) { reject(new ResearchError("aborted")); return; }
        const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(structuredClone(RESEARCH_FIXTURE_ANSWER)); }, delayMs);
        function onAbort() { clearTimeout(timer); reject(new ResearchError("aborted")); }
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
  };
}
