// The last gate before text written by an agent run can reach a stuck user.
// Any rule that matches discards the whole message (fail closed): partial
// redaction could still leave a leak or a phishing lure readable.

export const USER_MESSAGE_MAX_CHARS = 600;

const ALLOWED_HOST = "app.matrix-os.com";
const PROVIDER = /\b(anthropic|openai|clerk|stripe|hetzner|cloudflare|postgres(?:ql)?)\b/i;
const ANY_SCHEME_URL = /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`]+/gi;
const BARE_WWW = /\bwww\./i;
const UNIX_PATH = /\/[^\s/]+\//;
const WINDOWS_PATH = /\\[^\s\\]+\\/;
const HOME_PATH = /~\//;
const STACK_FRAME = /\bat\s+\S+\s+\([^)]*:\d+(?::\d+)?\)/;
const ERROR_PREFIX = /[A-Za-z]*Error:/;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const MARKDOWN_LINK = /!?\[[^\]]*\]\([^)]*\)/;
const HTML_TAG = /<\/?[a-z!][^>]*>/i;

function isAllowedUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw.replace(/[.,;:!?)]+$/, ""));
  } catch (err: unknown) {
    if (err instanceof TypeError) return false;
    throw err;
  }
  return url.protocol === "https:" && url.hostname === ALLOWED_HOST && url.port === ""
    && url.username === "" && url.password === "";
}

/** The trimmed message when it is safe to show a user, otherwise null. */
export function assertSafeUserMessage(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > USER_MESSAGE_MAX_CHARS) return null;
  if (PROVIDER.test(trimmed) || EMAIL.test(trimmed) || MARKDOWN_LINK.test(trimmed) || HTML_TAG.test(trimmed)) return null;
  if (STACK_FRAME.test(trimmed) || ERROR_PREFIX.test(trimmed) || BARE_WWW.test(trimmed)) return null;
  const urls = trimmed.match(ANY_SCHEME_URL) ?? [];
  if (!urls.every(isAllowedUrl)) return null;
  // Allowed links legitimately contain slashes, so check paths on the rest.
  const withoutUrls = trimmed.replace(ANY_SCHEME_URL, " ");
  if (UNIX_PATH.test(withoutUrls) || WINDOWS_PATH.test(withoutUrls) || HOME_PATH.test(withoutUrls)) return null;
  return trimmed;
}
