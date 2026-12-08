// Terminal names, addresses and the directory (spec 2772 S1–S4). WS-1 owns this file.
// An address is `<computer>:<space>/<n>`, for example `main:matrix-os-site/3`.
// The runtime knows `<space>/<n>`; each client prefixes the computer slug from
// its computer directory, so a gateway never names other computers.
import { z } from "zod/v4";

export const TERMINAL_ADDRESS_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}:[a-z0-9][a-z0-9._-]{0,63}\/[1-9][0-9]{0,4}$/;
export const TerminalAddressSchema = z.string().regex(TERMINAL_ADDRESS_PATTERN);
export type TerminalAddress = z.infer<typeof TerminalAddressSchema>;

export const TerminalComputerSlugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);
export const TerminalSpaceSlugSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
export const TerminalAddressNumberSchema = z.number().int().min(1).max(99_999);
export const TerminalLocalAddressSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}\/[1-9][0-9]{0,4}$/);

export interface ParsedTerminalAddress {
  computer: string;
  space: string;
  number: number;
}

export function parseTerminalAddress(value: string): ParsedTerminalAddress | null {
  if (!TERMINAL_ADDRESS_PATTERN.test(value)) return null;
  const colon = value.indexOf(":");
  const slash = value.lastIndexOf("/");
  return { computer: value.slice(0, colon), space: value.slice(colon + 1, slash), number: Number(value.slice(slash + 1)) };
}

export function formatTerminalAddress(address: ParsedTerminalAddress): string {
  const formatted = `${address.computer}:${address.space}/${address.number}`;
  return TerminalAddressSchema.parse(formatted);
}

/**
 * A folder or project name as a space slug: lower case, unsafe characters
 * become `-`, never empty. Stable for the same input.
 */
export function terminalSpaceSlug(name: string): string {
  const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 64);
  return TerminalSpaceSlugSchema.safeParse(slug).success ? slug : "space";
}

const ADDRESS_IN_TEXT = /(?<![A-Za-z0-9._:/@-])([a-z0-9][a-z0-9-]{0,31}:[a-z0-9][a-z0-9._-]{0,63}\/[1-9][0-9]{0,4})(?![0-9A-Za-z_/])/g;
const MAX_TEXT_SCAN = 4_096;
const MAX_MATCHES_PER_LINE = 32;

/** Addresses in one line of terminal output, with their columns. Literal scan only. */
export function findTerminalAddresses(line: string): Array<{ address: string; start: number; end: number }> {
  const text = line.slice(0, MAX_TEXT_SCAN);
  const found: Array<{ address: string; start: number; end: number }> = [];
  for (const match of text.matchAll(ADDRESS_IN_TEXT)) {
    if (found.length >= MAX_MATCHES_PER_LINE) break;
    const address = match[1]!;
    // A URL scheme (`https://…`) or a port (`host:8080/`) is not an address: the space must not start with `/`.
    if (!parseTerminalAddress(address)) continue;
    found.push({ address, start: match.index!, end: match.index! + address.length });
  }
  return found;
}

export const TerminalDirectoryStatusSchema = z.enum(["running", "idle", "working", "blocked", "done", "error", "exited"]);
export type TerminalDirectoryStatus = z.infer<typeof TerminalDirectoryStatusSchema>;

/** One terminal on one computer, as the directory route returns it. */
export const TerminalDirectoryEntrySchema = z.object({
  ref: z.object({ workspaceId: z.string().max(64), tabId: z.string().max(64) }).strict(),
  name: z.string().min(1).max(200),
  space: TerminalSpaceSlugSchema,
  number: TerminalAddressNumberSchema,
  /** `<space>/<n>`; the client adds `<computer>:`. */
  localAddress: TerminalLocalAddressSchema,
  status: TerminalDirectoryStatusSchema,
  /** When the status was last reported or observed; the reader marks anything older than 10 s stale. */
  statusAt: z.string().datetime(),
  cwd: z.string().max(4_096),
  agent: z.string().max(80).optional(),
  updatedAt: z.string().datetime(),
}).strict();
export type TerminalDirectoryEntry = z.infer<typeof TerminalDirectoryEntrySchema>;

/** The most terminals one computer's directory lists. */
export const TERMINAL_DIRECTORY_MAX_ENTRIES = 10_000;
/** The most entries one directory page carries. */
export const TERMINAL_DIRECTORY_PAGE_MAX = 200;

export const TerminalDirectoryQuerySchema = z.object({
  cursor: z.string().regex(/^[0-9]{1,6}$/).optional(),
  limit: z.coerce.number().int().min(1).max(TERMINAL_DIRECTORY_PAGE_MAX).default(100),
}).strict();

export const TerminalDirectoryPageSchema = z.object({
  entries: z.array(TerminalDirectoryEntrySchema).max(TERMINAL_DIRECTORY_PAGE_MAX),
  nextCursor: z.string().regex(/^[0-9]{1,6}$/).nullable(),
  observedAt: z.string().datetime(),
}).strict();
export type TerminalDirectoryPage = z.infer<typeof TerminalDirectoryPageSchema>;

/**
 * A later page of one search: the result set fixed by the first page, and the
 * offset into it. Opaque to clients; it expires shortly after the first page.
 */
export const TerminalSearchCursorSchema = z.string().regex(/^[0-9a-f]{16}\.[0-9]{1,4}$/);

/** `GET /api/terminal/search` (spec 2772 S2, S5). `q` is literal text, never a pattern. */
export const TerminalSearchQuerySchema = z.object({
  q: z.string().min(1).max(128),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: TerminalSearchCursorSchema.optional(),
  since: z.string().datetime().optional(),
  agentsOnly: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  /** The slug the client calls this computer, so `<computer>:<space>/<n>` matches. */
  computer: TerminalComputerSlugSchema.optional(),
}).strict();
export type TerminalSearchQuery = z.infer<typeof TerminalSearchQuerySchema>;

export const TerminalSearchHitSchema = z.object({
  entry: TerminalDirectoryEntrySchema,
  /** 1-based line number in the terminal's captured text. */
  lineNumber: z.number().int().min(1).max(1_000_000),
  line: z.string().max(512),
  before: z.array(z.string().max(512)).max(3),
  after: z.array(z.string().max(512)).max(3),
}).strict();
export type TerminalSearchHit = z.infer<typeof TerminalSearchHitSchema>;

export const TerminalSearchResultSchema = z.object({
  hits: z.array(TerminalSearchHitSchema).max(50),
  nextCursor: TerminalSearchCursorSchema.nullable(),
  /** Terminals whose text was searched, and whether any could not be read in time. */
  searchedTerminals: z.number().int().min(0).max(100_000),
  partial: z.boolean(),
  observedAt: z.string().datetime(),
}).strict();
export type TerminalSearchResult = z.infer<typeof TerminalSearchResultSchema>;

/**
 * The search header (3c.5): never "No matches" when nothing was searched.
 * `searched` counts computers that answered; `total` all computers asked.
 * `incomplete` marks answers that left terminals unread or matches unread.
 */
export function terminalSearchHeader(input: { matches: number; searched: number; total: number; incomplete?: boolean }): string {
  if (input.searched === 0) return "No computers reachable · Retry";
  const tail = input.incomplete ? " · Incomplete results" : "";
  if (input.matches === 0) {
    return input.searched < input.total ? `No matches · Searched ${input.searched} of ${input.total} computers${tail}` : `No matches${tail}`;
  }
  const head = `${input.matches} ${input.matches === 1 ? "match" : "matches"} · ${input.searched} ${input.searched === 1 ? "computer" : "computers"}`;
  return input.searched < input.total ? `${head} · Searched ${input.searched} of ${input.total} computers${tail}` : `${head}${tail}`;
}
