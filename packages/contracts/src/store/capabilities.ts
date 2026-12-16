import { STORE_ARTIFACT_LIMITS } from "./review.js";

/**
 * Static capability analysis (R-PB-4/R-PB-5): integrations used in code or named in the manifest.
 * Pure over file texts; analyzing zero files is an error, never a pass.
 */
export interface StoreCapabilityAnalysis {
  ok: boolean;
  filesAnalyzed: number;
  integrations: { service: string; actions: string[] }[];
  notes: string[];
}

const CALL = /(?:callIntegration|integrations\.call)\(\s*["'`]([a-z][a-z0-9_]{0,47})["'`]\s*,\s*["'`]([a-z][a-z0-9_]{0,63})["'`]/g;
const NAMESPACE = /MatrixOS\.integrations\.([a-z][a-z0-9_]{0,47})\.([a-z][a-z0-9_]{0,63})\s*\(/g;
/** The app bridge call apps actually use: `window.MatrixOS.service(service, action, params)`. */
const SERVICE = /MatrixOS\??\.service\(\s*["'`]([a-z][a-z0-9_]{0,47})["'`]\s*,\s*["'`]([a-z][a-z0-9_]{0,63})["'`]/g;

// A manifest permission names the same service and action as a bridge call.
const INTEGRATION_PERMISSION = /^(?:integrations?:)?([a-z][a-z0-9_]{0,47})[.:]([a-z][a-z0-9_]{0,63})$/;
const MAX_DETECTED_ACTIONS = 256;

export function analyzeAppCapabilities(files: readonly { path: string; text: string }[], declared: readonly { service: string; actions: readonly string[] }[] = []): StoreCapabilityAnalysis {
  if (files.length === 0) return { ok: false, filesAnalyzed: 0, integrations: [], notes: ["No files were analyzed."] };
  const found = new Map<string, Set<string>>();
  let actionCount = 0;
  let overflow = false;
  const add = (service: string, action: string) => {
    const actions = found.get(service);
    if (actions?.has(action)) return;
    if (actionCount >= MAX_DETECTED_ACTIONS) { overflow = true; return; }
    if (actions) actions.add(action);
    else found.set(service, new Set([action]));
    actionCount += 1;
  };
  const notes: string[] = [];
  for (const file of files) {
    if (file.path === "matrix.json") {
      if (new TextEncoder().encode(file.text).length <= STORE_ARTIFACT_LIMITS.maxManifestBytes) {
        let manifest: { permissions?: unknown } | null;
        try { manifest = JSON.parse(file.text); }
        catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          notes.push("matrix.json could not be read as JSON.");
          continue;
        }
        if (Array.isArray(manifest?.permissions)) {
          for (const permission of manifest.permissions) {
            const match = typeof permission === "string" ? INTEGRATION_PERMISSION.exec(permission) : null;
            if (match) add(match[1]!, match[2]!);
          }
        }
      }
      continue;
    }
    for (const m of file.text.matchAll(CALL)) add(m[1]!, m[2]!);
    for (const m of file.text.matchAll(NAMESPACE)) add(m[1]!, m[2]!);
    for (const m of file.text.matchAll(SERVICE)) add(m[1]!, m[2]!);
    if (/\b(?:eval|new Function)\s*\(/.test(file.text) && !/\.min\.js$/.test(file.path)) notes.push(`${file.path} builds code at runtime, which reviewers check closely.`);
  }
  if (overflow) notes.unshift("Too many integration actions to analyze.");
  for (const d of declared) for (const action of d.actions) if (!found.get(d.service)?.has(action)) notes.push(`${d.service}.${action} is declared but not used by the code.`);
  return {
    ok: !overflow,
    filesAnalyzed: files.length,
    integrations: [...found.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([service, actions]) => ({ service, actions: [...actions].sort() })),
    notes: notes.slice(0, 20),
  };
}
