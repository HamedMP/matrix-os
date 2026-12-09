#!/usr/bin/env node
// View import boundary (spec 2773 L1-L3): Studio v2 views talk to Matrix only
// through @matrix-os/client, packages/ui and @matrix-os/brand.
//
// Strict paths (zero tolerance): no fetch()/WebSocket() with /api/ or /ws/
// literals, no renderer store imports, no ipc-contract, no window.matrixDesktop.
// Ratchet paths: the count of those per file may only fall
// (scripts/review/view-import-baseline.json).
//
// Usage: node scripts/review/check-view-imports.mjs [--root <dir>] [--baseline <file>] [--write-baseline]
// Prints "view-import summary: <violations> violation(s), <warnings> warning(s)" last. Exit 1 on violations.
import { readFile, readdir, writeFile, lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STRICT_PATHS = [
  'packages/ui/src/studio',
  'packages/ui/src/views',
  'packages/ui/src/view-picker',
  'packages/ui/src/connect-agent',
  'packages/ui/src/views-plugins',
  // DEV-ONLY (D14, hamed/studio-v2-dev): WS-3 Studio reads existing stores until its B1; moved to the ratchet here only.
];
export const RATCHET_PATHS = [
  'shell/src/components/studio', // DEV-ONLY (D14): WS-3 web Studio, same as the Electron path below
  'desktop/src/renderer/src/features/studio',
  'shell/src/components/Desktop.tsx',
  'shell/src/components/canvas',
  'desktop/src/renderer/src/features/desktop-shell',
  'packages/ui/src',
];
const SOURCE = /\.(?:ts|tsx|js|jsx|mjs)$/;
const SKIP = /(?:^|\/)(?:node_modules|dist|__tests__)(?:\/|$)|\.(?:test|spec)\.[tj]sx?$/;

/** Each rule: a name and a line test. Comment lines are skipped. */
export const RULES = [
  { name: 'raw-api-fetch', test: (line) => /\b(?:fetch|WebSocket|EventSource)\s*\(\s*[`'"][^`'"]*\/(?:api|ws)\//.test(line) },
  { name: 'api-literal', test: (line) => /[`'"]\/(?:api|ws)\/[A-Za-z0-9_-]/.test(line) && !/\b(?:fetch|WebSocket|EventSource)\s*\(/.test(line) },
  { name: 'renderer-store', test: (line) => /\bfrom\s+['"][^'"]*(?:\/stores\/|^@\/stores|shell\/src\/stores|renderer\/src\/stores)[^'"]*['"]/.test(line) || /from\s+['"]@\/stores/.test(line) },
  { name: 'ipc-contract', test: (line) => /\bfrom\s+['"][^'"]*ipc-contract[^'"]*['"]/.test(line) },
  { name: 'desktop-ipc', test: (line) => /\bwindow\.matrixDesktop\b|\bipcRenderer\b/.test(line) },
];

function isComment(line) {
  const trimmed = line.trim();
  return trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*');
}

export function findLineProblems(source) {
  const problems = [];
  source.split('\n').forEach((line, index) => {
    if (isComment(line)) return;
    for (const rule of RULES) if (rule.test(line)) problems.push({ rule: rule.name, line: index + 1 });
  });
  return problems;
}

async function listFiles(root, path) {
  const absolute = join(root, path);
  let info;
  try { info = await lstat(absolute); }
  catch (error) {
    if (error && error.code === 'ENOENT') return [];
    throw error;
  }
  if (info.isSymbolicLink()) return [];
  if (info.isFile()) return SOURCE.test(path) && !SKIP.test(path) ? [path] : [];
  if (!info.isDirectory()) return [];
  const out = [];
  for (const entry of await readdir(absolute)) {
    const child = `${path}/${entry}`;
    if (SKIP.test(child)) continue;
    out.push(...await listFiles(root, child));
  }
  return out;
}

export async function checkViewImports({ root, baseline, strictPaths = STRICT_PATHS, ratchetPaths = RATCHET_PATHS }) {
  if (strictPaths.length === 0) return { violations: ['No strict paths are configured (a vacuous pass is not allowed)'], warnings: [], counts: {}, scanned: 0 };
  const violations = [];
  const warnings = [];
  const counts = {};
  let scanned = 0;
  const strictFiles = new Set();
  for (const path of strictPaths) for (const file of await listFiles(root, path)) strictFiles.add(file);
  for (const file of [...strictFiles].sort()) {
    scanned += 1;
    for (const problem of findLineProblems(await readFile(join(root, file), 'utf8'))) {
      violations.push(`[${problem.rule}] ${file}:${problem.line} (strict view path: use @matrix-os/client)`);
    }
  }
  const ratchetFiles = new Set();
  for (const path of ratchetPaths) for (const file of await listFiles(root, path)) if (!strictFiles.has(file)) ratchetFiles.add(file);
  for (const file of [...ratchetFiles].sort()) {
    scanned += 1;
    const count = findLineProblems(await readFile(join(root, file), 'utf8')).length;
    if (count > 0) counts[file] = count;
  }
  for (const [file, count] of Object.entries(counts)) {
    const allowed = baseline[file] ?? 0;
    if (count > allowed) violations.push(`[ratchet] ${file}: ${count} direct API/IPC uses, baseline ${allowed}; route new calls through @matrix-os/client`);
  }
  for (const [file, allowed] of Object.entries(baseline)) {
    const count = counts[file] ?? 0;
    if (count < allowed) warnings.push(`[ratchet] ${file}: ${count} < baseline ${allowed}; lower the baseline (node scripts/review/check-view-imports.mjs --write-baseline)`);
  }
  return { violations, warnings, counts, scanned };
}

async function main(argv) {
  const args = { root: process.cwd(), baseline: null, write: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root') args.root = argv[++i];
    else if (argv[i] === '--baseline') args.baseline = argv[++i];
    else if (argv[i] === '--write-baseline') args.write = true;
    else throw new Error(`Unknown argument ${argv[i]}`);
  }
  const baselinePath = args.baseline ?? join(args.root, 'scripts/review/view-import-baseline.json');
  let baseline = {};
  try { baseline = JSON.parse(await readFile(baselinePath, 'utf8')).files ?? {}; }
  catch (error) {
    if (!(error && error.code === 'ENOENT')) throw error;
  }
  if (args.write) {
    const { counts } = await checkViewImports({ root: args.root, baseline: {} });
    const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
    await writeFile(baselinePath, `${JSON.stringify({ note: 'Counts may only fall (spec 2773 L2).', files: sorted }, null, 2)}\n`);
    console.log(`view-import baseline: ${Object.keys(sorted).length} file(s)`);
    return 0;
  }
  const result = await checkViewImports({ root: args.root, baseline });
  for (const line of result.violations) console.log(`  VIOLATION ${line}`);
  for (const line of result.warnings) console.log(`  WARNING ${line}`);
  console.log(`view-import summary: ${result.violations.length} violation(s), ${result.warnings.length} warning(s)`);
  return result.violations.length > 0 ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => {
    console.error('[check-view-imports] failed:', error instanceof Error ? error.message : error);
    process.exitCode = 2;
  });
}
