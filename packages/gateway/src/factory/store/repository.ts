/**
 * The factory store (spec 2730 "Data model"): one class with typed methods for
 * file versions, employees and pins, runs (claim keyed by card revision), stage
 * runs (one active per employee), events (seq, cap 1000), threads, messages
 * (dedupe on channel + source id), questions (first answer wins), channel
 * deliveries, trigger dedupe, and the runner inbox and outbox.
 *
 * Methods are grouped in layered files (files → employees → runs → stages →
 * threads → runner) to stay small. Group several writes atomically with
 * `repository.transaction(async (store) => { … })`; every method called on
 * `store` joins that transaction. State conflicts throw `FactoryError` with a
 * stable code (`revision_conflict`, `run_already_active`, `employee_busy`,
 * `stage_already_active`, `card_not_eligible`, `not_found`, `payload_too_large`).
 */
import type { FactoryStoreOptions } from "./base.js";
import { FactoryPeopleStore } from "./people-store.js";
import type { FactoryExecutor } from "./schema.js";

export class FactoryRepository extends FactoryPeopleStore {
  constructor(db: FactoryExecutor, options: FactoryStoreOptions = {}) {
    super(db, options);
  }

  /** Run `fn` with a repository bound to one transaction (or the current one). */
  transaction<T>(fn: (store: FactoryRepository) => Promise<T>): Promise<T> {
    return this.tx((trx) => fn(new FactoryRepository(trx, this.options)));
  }
}

export type { FactoryStoreOptions } from "./base.js";
export { contentSha, toFileVersionSummary, type AppendFileVersionInput, type FileVersionAuthor, type FileVersionRow } from "./files-store.js";
export type { CreateEmployeeInput, EmployeeIdentityPatch, EmployeeRoleRow, EmployeeRow, EmployeeStatusPatch } from "./employees-store.js";
export type { GithubLinkInput, LinearLinkInput, PersonLinkRow } from "./people-store.js";
export {
  CLAIMABLE_CARD_STATUSES, boundedEventData,
  type ClaimRunInput, type ListRunsQuery, type RunEventInput, type RunEventRow, type RunPatch, type RunRow, type UsageDelta,
} from "./runs-store.js";
export type { ApplyStageEventResult, CreateStageRunInput, StageRunPatch, StageRunRow } from "./stages-store.js";
export type {
  AnswerQuestionResult, AppendMessageInput, CreateQuestionInput, CreateThreadInput, DeliveryRow, MessageRow, QuestionRow,
  ThreadLinksPatch, ThreadRow,
} from "./threads-store.js";
export { TERMINAL_EVENT_KINDS, type InboxRow, type InboxStatus, type OutboxRow } from "./runner-store.js";
