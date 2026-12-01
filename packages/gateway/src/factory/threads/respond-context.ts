/**
 * Context for a respond step (spec 2730 "Talking to employees" 3): the
 * employee's pinned role, the run's repo, branch and card, a bounded thread
 * digest, and the run's state and open questions so the step can answer.
 */
import {
  FACTORY_LIMITS, digestLine, utf8Bytes,
  type AccessSource, type FactoryHarness, type RelayThreadMessage,
} from "@matrix-os/contracts/factory";
import type { FactoryRegistry } from "../files/registry.js";
import type { EmployeeRow, FactoryRepository, MessageRow, RunRow, ThreadRow } from "../store/repository.js";
import type { FactoryCard } from "../coordinator/types.js";

export interface RespondContext {
  role: { id: string; version: number; content: string } | null;
  harness: FactoryHarness | null;
  model: string | null;
  accessSource: AccessSource;
  repo: string | null;
  branch: string | null;
  card: {
    taskId: string; key: string | null; title: string; description: string; url: string | null;
    linearIdentifier: string | null; linearUrl: string | null;
  } | null;
  threadDigest: string;
  prior: Record<string, unknown>;
}

export interface RespondContextSource {
  build(input: { thread: ThreadRow; run: RunRow | null; employee: EmployeeRow }): Promise<RespondContext | null>;
}

const DIGEST_MESSAGES = 40;
const CARD_DESCRIPTION_BYTES = 16 * 1024;
const PRIOR_BYTES = 16 * 1024;

/** Trim to a UTF-8 byte budget without splitting a surrogate pair. */
export function truncateBytes(value: string, maxBytes: number): string {
  if (utf8Bytes(value) <= maxBytes) return value;
  let low = 0;
  let high = value.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (utf8Bytes(value.slice(0, mid)) <= maxBytes) low = mid;
    else high = mid - 1;
  }
  return value.slice(0, low).replace(/[\uD800-\uDBFF]$/u, "");
}

export function toRelayMessage(row: MessageRow): RelayThreadMessage {
  return {
    messageId: row.id, authorName: (row.author_name ?? row.author).slice(0, 120) || "Someone", channel: row.channel as RelayThreadMessage["channel"],
    member: row.member, body: row.body, at: new Date(row.created_at).toISOString(),
  };
}

/** The newest thread messages, oldest first, as plain text within the 16 KiB digest limit. */
export async function buildThreadDigest(store: FactoryRepository, thread: ThreadRow): Promise<string> {
  const afterSeq = Math.max(0, Number(thread.next_seq) - DIGEST_MESSAGES); // next_seq is the last assigned seq
  const rows = await store.listMessages(thread.id, { afterSeq, limit: DIGEST_MESSAGES });
  const lines = rows.map((row) => digestLine(row));
  // Keep the newest lines when the digest is over budget.
  let digest = lines.join("\n\n");
  while (lines.length > 1 && utf8Bytes(digest) > FACTORY_LIMITS.threadDigestBytes) {
    lines.shift();
    digest = lines.join("\n\n");
  }
  return truncateBytes(digest, FACTORY_LIMITS.threadDigestBytes);
}

function boundedPrior(prior: Record<string, unknown>): Record<string, unknown> {
  if (utf8Bytes(JSON.stringify(prior)) <= PRIOR_BYTES) return prior;
  const { questions: _questions, ...rest } = prior;
  return utf8Bytes(JSON.stringify(rest)) <= PRIOR_BYTES ? rest : { run: rest.run ?? null };
}

export function createRespondContextSource(options: {
  store: FactoryRepository;
  registry: Pick<FactoryRegistry, "getRole" | "getFactory">;
  cards?: { getCard(taskId: string): Promise<FactoryCard | null> };
}): RespondContextSource {
  const { store, registry } = options;
  return {
    async build({ thread, run, employee }) {
      const pins = await store.listEmployeeRoles([employee.id]);
      let roleId: string | null = null;
      let roleVersion: number | null = null;
      if (run) {
        const stages = await store.listStageRuns(run.id);
        const own = stages.filter((stage) => stage.employee_id === employee.id && stage.role_id).at(-1);
        if (own) { roleId = own.role_id; roleVersion = own.role_version; }
      }
      if (!roleId && pins[0]) { roleId = pins[0].role_id; roleVersion = pins[0].role_version; }
      const served = roleId ? await registry.getRole(roleId, roleVersion ?? undefined) : null;
      const factory = run ? await registry.getFactory(run.factory_id, run.factory_version) : null;
      const card = run && options.cards ? await options.cards.getCard(run.task_id) : null;
      const questions = run ? await store.listQuestions(run.id, { openOnly: true }) : [];
      return {
        role: served ? { id: served.id, version: served.version, content: served.content } : null,
        harness: served?.role.harness ?? null,
        model: served?.role.model ?? null,
        accessSource: employee.access_source as AccessSource,
        repo: factory?.definition.repo ?? null,
        branch: run?.branch ?? null,
        card: run ? {
          taskId: run.task_id, key: run.task_key ?? card?.key ?? null, title: (card?.title ?? run.title).slice(0, 160) || "Untitled card",
          description: truncateBytes(card?.description ?? "", CARD_DESCRIPTION_BYTES), url: null, linearIdentifier: null, linearUrl: null,
        } : null,
        threadDigest: await buildThreadDigest(store, thread),
        prior: boundedPrior({
          run: run ? {
            status: run.status, currentStage: run.current_stage, prNumber: run.pr_number, prUrl: run.pr_url, failureCode: run.failure_code,
          } : null,
          questions: questions.map((question) => ({ id: question.id, kind: question.kind, prompt: truncateBytes(question.prompt, 1024) })),
        }),
      };
    },
  };
}
