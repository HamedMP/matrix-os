// Lists the root Vitest suites that import or read the mobile app, one per line.
// ci.yml runs them for mobile-only pull requests, which skip the unit shards: a
// mobile change can break a parity or contract suite that imports apps/mobile.
import {readFileSync, readdirSync} from 'node:fs';
import {join, sep} from 'node:path';
import {pathToFileURL} from 'node:url';

const SUITE = /\.test\.tsx?$/;
// tests/e2e is owned by vitest.e2e.config.ts, not the root unit config.
const E2E = 'e2e/';

export function listMobileRootTests(root = process.cwd()) {
  const tests = join(root, 'tests');
  return readdirSync(tests, {recursive: true, encoding: 'utf8'})
    .map(path => path.split(sep).join('/'))
    .filter(path => SUITE.test(path) && !path.startsWith(E2E))
    .filter(path => readFileSync(join(tests, path), 'utf8').includes('apps/mobile'))
    .map(path => `tests/${path}`)
    .sort();
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const suites=listMobileRootTests();
  if(suites.length===0){
    console.error('No root suite references apps/mobile.');
    process.exit(1);
  }
  process.stdout.write(`${suites.join('\n')}\n`);
}
