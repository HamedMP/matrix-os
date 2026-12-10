import { createHash } from "node:crypto";
import {
  GITHUB_PR_FILES_ENDPOINT_MAX_FILES, SLACK_PR_REVIEW_FILES_PER_PAGE, SLACK_PR_REVIEW_GITHUB_PAGE_BYTES, SLACK_PR_REVIEW_GITHUB_PAGE_SIZES,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import { GithubReviewFilePageTooLarge } from "../bots/github-developer-review.js";
import type { BotIntegrationClient } from "../bots/integration-client.js";

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const repository = z.object({ id: z.number().int().positive().safe(), full_name: z.string().max(256), private: z.boolean() });
const revision = z.object({ sha, repo: repository });
const count = z.number().int().nonnegative();
const metadata = z.object({
  number: z.number().int().positive(), changed_files: z.number().int().positive(),
  additions: count, deletions: count, head: revision, base: revision
});
const filenameSchema = z.string().min(1).max(512).regex(/^[^\x00-\x1f\x7f]+$/);
const fileSchema = z.object({
  filename: filenameSchema, previous_filename: filenameSchema.optional(),
  status: z.enum(["modified", "added", "removed", "renamed"]), additions: count, deletions: count, changes: count,
  contents_url: z.string().max(4096), patch: z.string().min(1).max(SLACK_PR_REVIEW_GITHUB_PAGE_BYTES).optional()
});
const filesPage = z.array(fileSchema).min(1).max(SLACK_PR_REVIEW_FILES_PER_PAGE);

export type ReviewRequest = { pullNumber: number; expectedHead?: string };
type ReviewScope = { repositoryId: string; fullName: string; connectionId: string };
type ReviewFile = { filename: string; patch: string; previousFilename?: string };
export type ReviewPatch = Awaited<ReturnType<typeof readRoutedReviewPatch>>;

export class RoutedPatchUnavailable extends Error {
  constructor(readonly reason?: "provider_file_coverage") {
    super("A complete patch for the approved pull request is unavailable.");
    this.name = "RoutedPatchUnavailable";
  }
}

/** A review command in the other mapped channel cannot silently turn into a summary Run. */
export function mentionsPullReview(text: string) {
  return /^\s*(?:(?:<@U[A-Z0-9]+>|@Matrix)[:,]?\s+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?review\b/i.test(text) && /https:\/\/github\.com\/[^\s/<>]+\/[^\s/<>]+\/pull\//i.test(text);
}

function parseReviewTarget(link: string, remainingText: string, fullName: string): ReviewRequest | null {
  const match = /^https:\/\/github\.com\/([a-z0-9-]+\/[a-z0-9_.-]+)\/pull\/([1-9][0-9]{0,9})$/i.exec(link);
  if (!match || match[1]!.toLowerCase() !== fullName.toLowerCase() || Number(match[2]) > 2147483647) return null;
  const revisions = remainingText.match(/\b[0-9a-f]{40}\b/gi) ?? [];
  if (revisions.length > 1) return null;
  return { pullNumber: Number(match[2]), ...(revisions[0] ? { expectedHead: revisions[0].toLowerCase() } : {}) };
}

/** Require a review intent and exactly one canonical PR. Slack can wrap the URL in angle brackets. */
export function parseSlackReviewRequest(text: string, fullName: string): ReviewRequest | null {
  if (text.length > 4000 || !mentionsPullReview(text)) return null;
  const message = text.replace(/<(https?:\/\/[^|<>\s]+)\|([^|<>]{1,200})>/gi, (original, url: string, label: string) =>
    /https?:\/\//i.test(label) && label !== url ? original : "<" + url + ">");
  const links = message.match(/https?:\/\/[^\s<>]+/gi) ?? [];
  if (links.length !== 1) return null;
  const link = links[0]!;
  return parseReviewTarget(link, message.replace(link, ""), fullName);
}

const PILOT_LINK = /(?:https?:\/\/|(?:www\.)?github\.com\/)[^\s<>|]+/gi;
const PR_PATH = /\/pulls?(?:[/#?]|$)/i;
const LEADING_SLACK_MENTIONS = /^(?:(?:<@[USW][A-Z0-9]+>|<!subteam\^S[A-Z0-9]+(?:\|@?[\w-]+)?>|@Matrix)[,:]?\s+)+/i;
const REVIEW_REQUEST = /^(?:(?:can|could|would)\s+(?:you|someone|anyone)\s+)?(?:(?:please|plz)\s+)?review(?:\s+(?:this|(?:(?:this|the)\s+)?(?:(?:updated|latest)\s+)?(?:pr|pull request)))?$/i;
const REVIEW_AGAIN_REQUEST = /^(?:can|could|would)\s+(?:you|someone|anyone)\s+(?:(?:please|plz)\s+)?take\s+another\s+look\s+at$/i;
const PR_NEEDS_REVIEW = /^(?:this\s+)?(?:pr|pull request)\s+needs\s+(?:a\s+)?review$/i;
const QUOTED_REVIEW_PREFIX = /[`"“”]|(?:^|[\s([{])['‘]|(?:^|\n)[ \t]*(?:>|&gt;)/;
const NEGATED_REVIEW = /\b(?:do not|don['’]t|never|must not|should not)\s+(?:review|take\s+another\s+look)\b/i;

function normalizePilotReviewClause(clause: string): string {
  return clause.trimStart().replace(/^\*(?=\S)/, "").replace(LEADING_SLACK_MENTIONS, "").replace(/[\s:—?-]+$/, "");
}

function isPilotReviewClause(clause: string): boolean {
  return REVIEW_REQUEST.test(clause) || REVIEW_AGAIN_REQUEST.test(clause) || PR_NEEDS_REVIEW.test(clause);
}

function isPossiblePullLink(link: string): boolean {
  try {
    return PR_PATH.test(decodeURIComponent(link));
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    return PR_PATH.test(link) || /github\.com/i.test(link);
  }
}

/** The pilot accepts direct review requests with contextual links. Only the single approved PR is read. */
export function parsePilotSlackReviewRequest(text: string, fullName: string): ReviewRequest | null {
  if (text.length > 4000) return null;
  const targets = [...text.matchAll(PILOT_LINK)].filter(match => isPossiblePullLink(match[0]));
  if (targets.length !== 1) return null;
  const target = targets[0]!;
  const linkStart = target.index ?? 0;
  const beforeLink = text.slice(0, linkStart);
  const afterLink = text.slice(linkStart + target[0].length);
  const wrapped = beforeLink.endsWith("<");
  const wrapper = wrapped ? /^(?:\|([^<>\r\n]{1,200}))?>/.exec(afterLink) : null;
  const label = wrapper?.[1]?.trim() ?? "";
  if ((wrapped && !wrapper) || /https?:\/\/|github\.com\//i.test(label)) return null;
  const prefix = wrapped ? beforeLink.slice(0, -1) : beforeLink;
  if (QUOTED_REVIEW_PREFIX.test(prefix) || NEGATED_REVIEW.test(prefix)) return null;
  const before = normalizePilotReviewClause(prefix);
  // Only the clause next to the link can ask for review after an update.
  const lastClause = prefix.trimEnd().split(/[.!?]\s+/).at(-1) ?? "";
  const after = afterLink.slice(wrapper?.[0].length ?? 0).trimStart();
  if (NEGATED_REVIEW.test(after)) return null;
  const requestsReview = isPilotReviewClause(before) || isPilotReviewClause(normalizePilotReviewClause(lastClause));
  const prNeedsReview = before.length === 0 && /^needs\s+(?:a\s+)?review\b/i.test(after);
  if (!requestsReview && !prNeedsReview) return null;
  const request = parseReviewTarget(target[0], text.replace(PILOT_LINK, ""), fullName);
  const labeledPull = /^(?:PR\s*)?#([0-9]+)$/i.exec(label)?.[1];
  return labeledPull && Number(labeledPull) !== request?.pullNumber ? null : request;
}

/** GitHub can omit or truncate a patch. Require complete hunk and file totals before considering it usable. */
function completeHunks(file: z.infer<typeof fileSchema>, patch: string): boolean {
  if (file.status === "removed" && file.additions !== 0) return false;
  let oldRemaining = 0, newRemaining = 0, added = 0, deleted = 0, hunks = 0;
  for (const line of patch.replace(/\n$/, "").split("\n")) {
    const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?:.*)$/.exec(line);
    if (header) {
      if (oldRemaining || newRemaining) return false;
      oldRemaining = Number(header[1] ?? 1);
      newRemaining = Number(header[2] ?? 1);
      hunks++;
    } else if (!hunks) return false;
    else if (line.startsWith("+")) { added++; newRemaining--; }
    else if (line.startsWith("-")) { deleted++; oldRemaining--; }
    else if (line.startsWith(" ")) { oldRemaining--; newRemaining--; }
    else if (line !== "\\ No newline at end of file") return false;
    if (oldRemaining < 0 || newRemaining < 0) return false;
  }
  return hunks > 0 && !oldRemaining && !newRemaining && added === file.additions && deleted === file.deletions
    && added + deleted === file.changes && file.changes > 0;
}

function hasValidPathSegments(filename: string) {
  return filename.split("/").every(segment => segment && segment !== "." && segment !== "..");
}

function verifiedFile(file: z.infer<typeof fileSchema>): ReviewFile | undefined {
  const { filename, previous_filename, patch } = file;
  if (patch !== undefined) return completeHunks(file, patch) ? { filename, patch } : undefined;
  if (file.status !== "renamed" || file.additions || file.deletions || file.changes
    || !previous_filename || previous_filename === filename || !hasValidPathSegments(previous_filename)) return undefined;
  // GitHub omits hunks for unchanged renames. Keep both paths in the source proof.
  return { filename, patch: "", previousFilename: previous_filename };
}

function hasPinnedFileUrl(file: z.infer<typeof fileSchema>, fullName: string, revision: string) {
  const url = URL.parse(file.contents_url);
  if (!url || url.origin !== "https://api.github.com" || url.username || url.password || url.hash || url.search !== '?ref=' + revision) return false;
  if (!hasValidPathSegments(file.filename)) return false;
  const prefix = '/repos/' + fullName + '/contents/';
  const path = decodeURIComponent(url.pathname);
  return path.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase() && path.slice(prefix.length) === file.filename;
}

export async function readRoutedReviewPatch(input: {
  client: Pick<BotIntegrationClient, "inventory" | "call">; ownerId: string; scope: ReviewScope;
  request: ReviewRequest; current(): Promise<boolean>; signal: AbortSignal;
  /** Stage verified files provisionally. Only a successful return establishes complete source coverage. */
  onFile?(file: ReviewFile): Promise<void>;
}) {
  const { client, ownerId, scope, request, signal, onFile } = input;
  const check = async () => {
    if (signal.aborted || !await input.current() || signal.aborted) throw new RoutedPatchUnavailable();
  };
  await check();
  const connections = (await client.inventory(ownerId, signal)).filter(c => c.service === "github" && c.connectionId === scope.connectionId);
  const account = connections[0];
  if (!account || connections.length !== 1) throw new RoutedPatchUnavailable();
  const call = async (action: "get_pr" | "list_pr_files", pagination?: { page: number; perPage: number }) => {
    await check();
    const params = { repo: scope.fullName, pullNumber: request.pullNumber, ...pagination };
    return (await client.call(ownerId, {
      service: "github", action, read: true, label: account.label,
      connectionId: scope.connectionId, params
    }, signal)).data;
  };
  const readMetadata = async () => {
    const result = metadata.safeParse(await call("get_pr"));
    if (!result.success || result.data.number !== request.pullNumber || request.expectedHead && request.expectedHead !== result.data.head.sha
      || result.data.base.repo.private !== result.data.head.repo.private
      || ![result.data.base, result.data.head].every(ref => String(ref.repo.id) === scope.repositoryId &&
        ref.repo.full_name.toLowerCase() === scope.fullName.toLowerCase())) throw new RoutedPatchUnavailable();
    return result.data;
  };
  const before = await readMetadata();
  if (before.changed_files > GITHUB_PR_FILES_ENDPOINT_MAX_FILES) throw new RoutedPatchUnavailable("provider_file_coverage");
  const files: ReviewFile[] = [];
  const digest = createHash("sha256").update("[");
  // Per-read set bounded by the upstream's documented list coverage, discarded with this request.
  const seen = new Set<string>();
  let additions = 0, deletions = 0;
  let pageSizeIndex = 0;
  while (seen.size < before.changed_files) {
    const perPage = SLACK_PR_REVIEW_GITHUB_PAGE_SIZES[pageSizeIndex]!;
    let response: unknown;
    try {
      response = await call("list_pr_files", { page: seen.size / perPage + 1, perPage });
    } catch (error: unknown) {
      if (!(error instanceof GithubReviewFilePageTooLarge) || pageSizeIndex === SLACK_PR_REVIEW_GITHUB_PAGE_SIZES.length - 1) throw error;
      pageSizeIndex++;
      continue;
    }
    const page = filesPage.safeParse(response);
    const expected = Math.min(perPage, before.changed_files - seen.size);
    if (!page.success) throw new RoutedPatchUnavailable();
    if (page.data.length !== expected) throw new RoutedPatchUnavailable("provider_file_coverage");
    let encodedBytes = 2; // JSON array brackets
    for (const [index, file] of page.data.entries()) {
      const { filename } = file;
      const entry = verifiedFile(file);
      // GitHub pins deleted paths to the base and renamed paths to their new name at the head.
      const fileRevision = file.status === "removed" ? before.base.sha : before.head.sha;
      if (seen.has(filename) || !entry || !hasPinnedFileUrl(file, scope.fullName, fileRevision)) {
        throw new RoutedPatchUnavailable();
      }
      const encoded = JSON.stringify(entry);
      encodedBytes += Buffer.byteLength(encoded) + (index > 0 ? 1 : 0);
      if (encodedBytes > SLACK_PR_REVIEW_GITHUB_PAGE_BYTES) throw new RoutedPatchUnavailable();
      if (seen.size) digest.update(",");
      digest.update(encoded);
      seen.add(filename);
      additions += file.additions;
      deletions += file.deletions;
      if (onFile) {
        if (signal.aborted) throw new RoutedPatchUnavailable();
        await onFile(entry);
      } else {
        files.push(entry);
      }
    }
  }
  if (additions !== before.additions || deletions !== before.deletions) throw new RoutedPatchUnavailable();
  const after = await readMetadata();
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new RoutedPatchUnavailable();
  await check();
  const url = 'https://github.com/' + scope.fullName + '/pull/' + request.pullNumber;
  return {
    repositoryId: scope.repositoryId, url, head: before.head.sha, base: before.base.sha, files,
    digest: digest.update("]").digest("hex")
  };
}
