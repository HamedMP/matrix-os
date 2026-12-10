import { z } from "zod/v4";

const SAFE_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const UNSAFE_CLIENT_LABEL =
  /postgres(?:ql)?:\/\/|\/home\/|\/tmp\/|\/var\/|\/opt\/|\/etc\/|\/root\/|\/Users\/|[A-Za-z]:[\\/]|\.ssh\/|id_rsa|bearer\s+|sk-[A-Za-z0-9_-]+|password\s*[=:]|token\s*[=:]/i;
const UNSAFE_CLIENT_ERROR =
  /postgres|sqlite|mysql|openai|anthropic|twilio|pipedream|constraint|stack trace|zod|\/home\/|\/tmp\/|\/var\/|\/opt\/|\/etc\/|\/root\/|\/Users\/|[A-Za-z]:[\\/]|\.ssh\/|id_rsa|-----BEGIN (?:OPENSSH |RSA |EC |DSA |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----|(?:set-)?cookie\s*:|bearer\s+|authorization\s*[=:]\s*(?:basic|bearer)|\bbasic\s+[A-Za-z0-9+/=]{8,}|(?:aws_)?secret(?:_access_key)?\s*[=:]|api[_-]?key\s*[=:]|client[_-]?secret\s*[=:]|access[_-]?token\s*[=:]|credential\s*[=:]|session(?:id|_id|token|_token)?\s*[=:]|password\s*[=:]|token\s*[=:]|ghp_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|sk_(?:live|test)_[A-Za-z0-9]{12,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]+/i;
const textEncoder = new TextEncoder();

export function canonicalReferenceId(max = 160) {
  return z.string()
    .min(1)
    .max(max)
    .regex(SAFE_REFERENCE, "Invalid reference identifier")
    .refine((value) => !value.includes(".."), {
      message: "Reference cannot contain traversal",
    });
}

export function canonicalBoundedText(maxChars: number, maxBytes: number) {
  return z.string()
    .min(1)
    .max(maxChars)
    // Wire/display budgets use JavaScript UTF-16 units. Newer Zod releases
    // count Unicode code points in .max(), so retain the existing bound here.
    .refine((value) => value.length <= maxChars, { message: "Text exceeds character limit" })
    .refine((value) => value.trim().length > 0, { message: "Text cannot be blank" })
    .refine((value) => textEncoder.encode(value).byteLength <= maxBytes, {
      message: "Text exceeds byte limit",
    });
}

export function canonicalSafeLabel(maxChars: number, maxBytes: number) {
  return canonicalBoundedText(maxChars, maxBytes).refine(
    (value) => !UNSAFE_CLIENT_LABEL.test(value),
    { message: "Text is not safe for clients" },
  );
}

export function canonicalSafeErrorText(maxChars: number, maxBytes: number) {
  return canonicalBoundedText(maxChars, maxBytes).refine(
    (value) => !UNSAFE_CLIENT_ERROR.test(value),
    { message: "Error text is not safe for clients" },
  );
}

export function canonicalOwnerRelativePath(maxChars = 4_096, maxBytes = 16 * 1024) {
  return canonicalBoundedText(maxChars, maxBytes)
    .refine((value) => !value.startsWith("/") && !value.startsWith("~") && !value.includes("\\") && !value.includes("\0"), {
      message: "Owner reference must be a relative POSIX path",
    })
    .refine((value) => !value.split("/").some((part) => part === "" || part === "." || part === ".."), {
      message: "Owner reference cannot contain traversal",
    });
}

export function canonicalEncodedByteLength(value: unknown): number {
  return textEncoder.encode(JSON.stringify(value)).byteLength;
}

export const CanonicalProviderDriverKindSchema = z.enum([
  "kernel",
  "matrix_pi",
  "hermes",
  "openclaw",
  "codex",
  "claude_code",
  "opencode",
  "pi",
  "antigravity",
  "matrix_bot",
  "matrix_pi",
]);

export const CanonicalChatExecutionRootRefSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("project"),
    projectId: canonicalReferenceId(160),
  }).strict(),
  z.object({
    kind: z.literal("worktree"),
    projectId: canonicalReferenceId(160),
    worktreeId: canonicalReferenceId(128),
  }).strict(),
  /** A recipe bot's private workspace; the gateway derives its path from owner and bot id. */
  z.object({
    kind: z.literal("bot_workspace"),
    botId: z.string().regex(/^bot_[a-z0-9]{8,64}$/),
  }).strict(),
]);

export type CanonicalProviderDriverKind = z.infer<typeof CanonicalProviderDriverKindSchema>;
export type CanonicalChatExecutionRootRef = z.infer<typeof CanonicalChatExecutionRootRefSchema>;

/** Project that owns an execution root; bot workspaces belong to no Project. */
export function canonicalExecutionRootProjectId(root: CanonicalChatExecutionRootRef): string | undefined {
  return root.kind === "bot_workspace" ? undefined : root.projectId;
}
