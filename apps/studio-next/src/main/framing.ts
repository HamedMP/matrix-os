/**
 * Browser tabs that still render as an iframe (before they move to `<webview>`) can show sites
 * that refuse framing: for subframes of our own windows only, X-Frame-Options and the CSP
 * `frame-ancestors` directive are dropped. Framing protects a site from a hostile framer; the
 * framer here is the person's own app. Every other response is left as it is.
 */
export function allowFraming(headers: Record<string, string[]>): Record<string, string[]> {
  const next: Record<string, string[]> = {};
  for (const [name, values] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (lower === "x-frame-options") continue;
    if (lower === "content-security-policy") {
      const kept = values
        .map((value) => value.split(";").map((part) => part.trim()).filter((part) => part && !/^frame-ancestors(\s|$)/i.test(part)).join("; "))
        .filter(Boolean);
      if (kept.length > 0) next[name] = kept;
      continue;
    }
    next[name] = values;
  }
  return next;
}
