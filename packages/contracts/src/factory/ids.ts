/**
 * Software factory identifiers (spec 2730 "Data model"). Every id is a fixed
 * prefix plus a random tail; every name that reaches a path, a SQL value or a
 * provider URL is validated by one of these patterns first.
 */
import { z } from "zod/v4";

export const FACTORY_ID_PREFIXES = {
  employee: "emp",
  run: "run",
  stageRun: "stg",
  thread: "thr",
  message: "msg",
  question: "q",
} as const;
export type FactoryIdPrefix = (typeof FACTORY_ID_PREFIXES)[keyof typeof FACTORY_ID_PREFIXES];

const TAIL = "[A-Za-z0-9_-]{6,64}";
const prefixed = (prefix: FactoryIdPrefix) => z.string().regex(new RegExp(`^${prefix}_${TAIL}$`));

export const EmployeeIdSchema = prefixed("emp");
export const RunIdSchema = prefixed("run");
export const StageRunIdSchema = prefixed("stg");
export const ThreadIdSchema = prefixed("thr");
export const MessageIdSchema = prefixed("msg");
export const QuestionIdSchema = prefixed("q");
export type EmployeeId = z.infer<typeof EmployeeIdSchema>;
export type RunId = z.infer<typeof RunIdSchema>;
export type StageRunId = z.infer<typeof StageRunIdSchema>;
export type ThreadId = z.infer<typeof ThreadIdSchema>;
export type MessageId = z.infer<typeof MessageIdSchema>;
export type QuestionId = z.infer<typeof QuestionIdSchema>;

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** A new random id such as `run_3kQ9…` (20 base-62 characters, about 119 bits). Works in Node and browsers. */
export function newFactoryId<P extends FactoryIdPrefix>(prefix: P): `${P}_${string}` {
  const bytes = new Uint8Array(20);
  globalThis.crypto.getRandomValues(bytes);
  let tail = "";
  for (const byte of bytes) tail += ALPHABET[byte % ALPHABET.length];
  return `${prefix}_${tail}`;
}

/** Factory and role ids: `^[a-z0-9][a-z0-9-]{0,31}$`; also the file name under `~/agents/factories|roles/`. */
export const FactorySlugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "Use lowercase letters, digits and dashes (max 32)");
export const FactoryDefinitionIdSchema = FactorySlugSchema;
export const RoleIdSchema = FactorySlugSchema;

/** `owner/name` on GitHub; no `..`, no leading dot. */
export const GithubRepoSchema = z.string().max(140)
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/)
  .refine((value) => !value.includes(".."), "Invalid repository");

/**
 * A branch or ref name: git-safe characters only, no `..`, `//`, leading `-` or `/`,
 * trailing `/` or `.`, and no path part that starts with `.` or ends with `.lock`.
 */
export const GitRefSchema = z.string().min(1).max(200)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/)
  .refine((value) => !value.includes("..") && !value.includes("//") && !value.endsWith("/") && !value.endsWith(".")
    && value.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".lock")), "Invalid ref");

/** Linear issue identifier such as `ENG-600`. */
export const LinearIdentifierSchema = z.string().regex(/^[A-Z]{2,10}-[0-9]{1,7}$/);
/** Slack channel id such as `C0123456789`. */
export const SlackChannelIdSchema = z.string().regex(/^[CG][A-Z0-9]{8,14}$/);
/** Slack user id such as `U0123456789`. */
export const SlackUserIdSchema = z.string().regex(/^[UW][A-Z0-9]{8,14}$/);
/** Slack message timestamp such as `1712345678.000100`. */
export const SlackTsSchema = z.string().regex(/^[0-9]{9,11}\.[0-9]{6}$/);
/** GitHub login. */
export const GithubLoginSchema = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/);
/** Idempotency keys sent by clients and adapters (`clientMessageId`, `clientRequestId`). */
export const FactoryClientKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/);

/** Board actor kinds added by spec 2730 to spec 2699's `ActorRef`. */
export type FactoryActorRef = `factory:${string}`;
export type EmployeeActorRef = `employee:${string}`;
export const FactoryActorRefSchema = z.string().regex(/^factory:[a-z0-9][a-z0-9-]{0,31}$/)
  .transform((value) => value as FactoryActorRef);
export const EmployeeActorRefSchema = z.string().regex(new RegExp(`^employee:emp_${TAIL}$`))
  .transform((value) => value as EmployeeActorRef);

export function factoryActor(factoryId: string): FactoryActorRef {
  return `factory:${FactorySlugSchema.parse(factoryId)}`;
}

export function employeeActor(employeeId: string): EmployeeActorRef {
  return `employee:${EmployeeIdSchema.parse(employeeId)}`;
}

/** What a board assignee means to the factory, or null when it is a person, agent or system actor. */
export function parseFactoryAssignee(
  assignee: string | null | undefined,
): { kind: "factory"; factoryId: string } | { kind: "employee"; employeeId: string } | null {
  if (!assignee) return null;
  if (FactoryActorRefSchema.safeParse(assignee).success) return { kind: "factory", factoryId: assignee.slice("factory:".length) };
  if (EmployeeActorRefSchema.safeParse(assignee).success) return { kind: "employee", employeeId: assignee.slice("employee:".length) };
  return null;
}
