import { extractTargetFacts } from "./risk-rules.js";

/**
 * G3 (section 84 answers §2): runs in the page's isolated world through `Runtime.callFunctionOn` on the
 * observed document. Finds the observed element the way MATRIX_ACTION does (cdp-dom.ts) and returns its
 * risk facts and the page title; `ok: false` for a stale observation or unknown ref (the gate then asks).
 */
export const DESCRIBE_FUNCTION = `function MATRIX_DESCRIBE(observationId, ref) {
  const doc = this; const state = globalThis.__matrixBrowserObservation;
  if (!state || state.id !== observationId || state.document !== doc || state.url !== doc.URL) return {ok:false};
  const row = state.nodes.get(ref); const e = row && row.element;
  if (!e || !e.isConnected || e.ownerDocument !== doc) return {ok:false};
  const extract = (${extractTargetFacts.toString()});
  return {ok:true, facts: extract(e), title: String(doc.title || '').slice(0, 80)};
}`;

/** The gate's origin: the top-level page's host, lowercase, IDN as punycode, port only when non-default. */
export function originOf(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    // Not a URL: no origin, so no grant or pre-approval can match.
    return "";
  }
}
