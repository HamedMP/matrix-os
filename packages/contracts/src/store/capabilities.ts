/**
 * Static capability analysis (R-PB-4/R-PB-5): which integrations and actions the code calls.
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

export function analyzeAppCapabilities(files: readonly { path: string; text: string }[], declared: readonly { service: string; actions: readonly string[] }[] = []): StoreCapabilityAnalysis {
  if (files.length === 0) return { ok: false, filesAnalyzed: 0, integrations: [], notes: ["No files were analyzed."] };
  const found = new Map<string, Set<string>>();
  const add = (service: string, action: string) => { const set = found.get(service) ?? new Set<string>(); set.add(action); found.set(service, set); };
  const notes: string[] = [];
  for (const file of files) {
    for (const m of file.text.matchAll(CALL)) add(m[1]!, m[2]!);
    for (const m of file.text.matchAll(NAMESPACE)) add(m[1]!, m[2]!);
    for (const m of file.text.matchAll(SERVICE)) add(m[1]!, m[2]!);
    if (/\b(?:eval|new Function)\s*\(/.test(file.text) && !/\.min\.js$/.test(file.path)) notes.push(`${file.path} builds code at runtime, which reviewers check closely.`);
  }
  for (const d of declared) for (const action of d.actions) if (!found.get(d.service)?.has(action)) notes.push(`${d.service}.${action} is declared but not used by the code.`);
  return {
    ok: true,
    filesAnalyzed: files.length,
    integrations: [...found.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([service, actions]) => ({ service, actions: [...actions].sort() })),
    notes: notes.slice(0, 20),
  };
}
