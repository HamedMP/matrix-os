export const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
export const GMAIL_MAX_URL_LENGTH = 8192;

export function gmailUrl(url: string, params?: Record<string, string>, method = "GET"): URL {
  const target = new URL(url);
  for (const [key, value] of Object.entries(params ?? {})) target.searchParams.set(key, value);
  // Gmail defaults list calls to 100. Include the explicit bounded page in the URL budget.
  if (method === "GET" && /\/(messages|threads|history)$/.test(target.pathname) && !target.searchParams.has("maxResults")) {
    target.searchParams.set("maxResults", "100");
  }
  return target;
}

export function fitsGmailUrlBudget(url: string, params?: Record<string, string>): boolean {
  return gmailUrl(url, params).href.length <= GMAIL_MAX_URL_LENGTH;
}

export function gmailInboxThreadsUrl(pageToken?: string): URL {
  return gmailUrl(`${GMAIL_API_BASE}/threads`, {
    labelIds: "INBOX", maxResults: "30", fields: "threads(id,snippet),nextPageToken",
    ...(pageToken ? { pageToken } : {}),
  });
}
