/**
 * The variables a hidden, tool-free Claude process takes from the Claude Chat instance's credential resolver: every
 * credential the resolver can supply (owner key with its endpoint and headers, or an OAuth or auth token), plus proxy
 * and locale. Shared by the project setup interview and Source control's commit message draft, so a token or a
 * key's base URL never reaches one path and not the other: an OAuth route that lost its token would fall back to the
 * login under HOME (another account), and a key without its base URL would go to the default Anthropic endpoint.
 */
export const CLAUDE_CREDENTIAL_ENV = [
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_OAUTH_TOKEN",
  "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "LANG", "LC_ALL", "TZ",
] as const;
