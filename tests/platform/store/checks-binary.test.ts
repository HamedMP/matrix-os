import { describe, expect, it } from 'vitest';
import { runStoreChecks } from '../../../packages/platform/src/store/checks-worker.js';

/** A fake key in the Anthropic key shape, assembled at runtime so no key-shaped literal is committed. */
const FAKE_KEY = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123'].join('-');
const text = (path: string, value: string) => ({ path, bytes: Buffer.from(value) });
const sqlite = { path: 'data.sqlite', bytes: Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.from(FAKE_KEY)]) };

describe('server rescan and binary files (Codex P0)', () => {
  it('reports how many binary files it did not scan instead of counting them as checked', () => {
    const rows = runStoreChecks([text('index.html', '<html>Garden</html>'), sqlite], [], 100);
    expect(rows.find(r => r.checkId === 'secret_rescan')).toEqual({ checkId: 'secret_rescan', status: 'passed', detail: '1_text_files_1_binary_not_scanned' });
  });

  it('still fails on a secret in a text file next to a binary one', () => {
    const rows = runStoreChecks([text('index.html', '<html>Garden</html>'), text('src/key.ts', `const k = '${FAKE_KEY}';`), sqlite], [], 100);
    expect(rows.find(r => r.checkId === 'secret_rescan')).toMatchObject({ status: 'failed', detail: 'high_confidence_secret' });
  });
});
