import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { generateTemplateManifest, smartSyncTemplate } from '../../packages/kernel/src/boot';

// Outcome: OS icons reach existing homes (new ones are added, unchanged old
// shipped versions are replaced) while user-replaced or uploaded icons are never
// touched. Faults caught: icons skipped entirely (kernel), existing icons never
// refreshed (host), a customized icon overwritten, a stale shipped manifest.
const root = process.cwd();
const script = join(root, 'distro/customer-vps/host-bin/matrix-sync-bundled-home-assets');
const realIcons = join(root, 'home/system/icons');
const realManifest = JSON.parse(readFileSync(join(root, 'home/.shipped-icons.json'), 'utf8'));
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const temporaryRoots: string[] = [];
afterEach(() => { for (const path of temporaryRoots.splice(0)) rmSync(path, { recursive: true, force: true }); });

// The white-square versions shipped before 8b6df687a7 (ENG-763).
const eng763OldHashes: Record<string, string> = {
  'birthdays.png': '5191d1d7fe786d07449ecb4283c714f1c19491afa0a766347a058dddd48d3ee3',
  'chores.png': 'be415d063a58643bfac8d43a2871bf00cde19fa3bd638f2b60c5672e38d8d619',
  'events.png': '52ca3a9eae8d2aa2473926ab6c3620da3d3a8a6b703698fc914433f13fbd9080',
  'brain-people.png': '760ae0aae0ef32a2609e07611db61f1b43a2d38c0edcaff8dc961a5164a1eafc',
  'brain-subscriptions.png': '42033acea0f4e6b417f2798c7c69fdd689d63f5d3cb96bbb340cc087eb9bd68d',
};

type Engine = 'host' | 'kernel';

function fixture(engine: Engine) {
  const temp = mkdtempSync(join(tmpdir(), 'matrix-shipped-icons-'));
  temporaryRoots.push(temp);
  const appDir = join(temp, 'app');
  const template = join(appDir, 'home');
  const home = join(temp, 'home');
  const templateHashes: Record<string, string> = {};
  const shipped: Record<string, string[]> = {};
  const write = (base: string, path: string, bytes: string | Buffer) => {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), bytes);
  };
  write(home, 'system/soul.md', 'existing home');
  const icon = (name: string, bytes: string | Buffer, olderShipped: Array<string | Buffer> = []) => {
    write(template, `system/icons/${name}`, bytes);
    templateHashes[`system/icons/${name}`] = hash(bytes);
    shipped[name] = [hash(bytes), ...olderShipped.map(hash)];
  };
  const save = (shippedManifest: string = JSON.stringify({ version: 1, icons: shipped })) => {
    write(template, '.template-manifest.json', JSON.stringify(templateHashes));
    write(template, '.shipped-icons.json', shippedManifest);
  };
  const sync = () => {
    if (engine === 'kernel') return smartSyncTemplate(home, template);
    const result = spawnSync('bash', [script], {
      cwd: root, encoding: 'utf8', timeout: 10_000,
      env: { ...process.env, APP_DIR: appDir, MATRIX_HOME: home, MATRIX_NODE_BIN: process.execPath },
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    return null;
  };
  const log = () => readFileSync(join(home, 'system/logs/template-sync.log'), 'utf8');
  const homeIcon = (name: string) => readFileSync(join(home, 'system/icons', name));
  return { temp, template, home, write, icon, save, sync, log, homeIcon };
}

describe.each<Engine>(['host', 'kernel'])('%s template sync: OS icons are template-managed if unchanged', (engine) => {
  it("adds Mail's v3-mail.png to an existing home that never received it", () => {
    const f = fixture(engine);
    const mail = readFileSync(join(realIcons, 'v3-mail.png'));
    f.icon('v3-mail.png', mail);
    f.save();
    f.sync();
    expect(f.homeIcon('v3-mail.png')).toEqual(mail);
    expect(f.log()).toContain('Added: system/icons/v3-mail.png');
  });

  it.each(Object.keys(eng763OldHashes))('replaces the old shipped %s with the new template version', (name) => {
    const f = fixture(engine);
    const next = readFileSync(join(realIcons, name));
    const old = `old white-square ${name}`;
    f.icon(name, next, [old]);
    f.write(f.home, `system/icons/${name}`, old);
    f.save();
    f.sync();
    expect(f.homeIcon(name)).toEqual(next);
    expect(f.log()).toContain(`Updated: system/icons/${name}`);
    expect(JSON.parse(readFileSync(join(f.home, '.template-manifest.json'), 'utf8'))[`system/icons/${name}`]).toBe(hash(next));
    const logBefore = f.log();
    f.sync();
    expect(f.homeIcon(name)).toEqual(next);
    expect(f.log().slice(logBefore.length)).not.toContain('Updated:');
  });

  it('never touches a user-replaced icon whose bytes Matrix never shipped', () => {
    const f = fixture(engine);
    f.icon('chores.png', 'new chores', ['old chores']);
    f.write(f.home, 'system/icons/chores.png', 'owner drawing');
    f.save();
    f.sync();
    expect(f.homeIcon('chores.png').toString()).toBe('owner drawing');
    expect(f.log()).toContain('Skipped: system/icons/chores.png (customized by user)');
  });

  it('never touches a user-uploaded icon that is not in the template', () => {
    const f = fixture(engine);
    f.icon('chores.png', 'new chores');
    f.write(f.home, 'system/icons/my-upload.png', 'my upload');
    f.save();
    f.sync();
    expect(f.homeIcon('my-upload.png').toString()).toBe('my upload');
    expect(JSON.parse(readFileSync(join(f.home, '.template-manifest.json'), 'utf8'))['system/icons/my-upload.png']).toBeUndefined();
  });

  it('skips a symlinked icon without reading or replacing its target', () => {
    const f = fixture(engine);
    f.icon('events.png', 'new events', ['old events']);
    const target = join(f.temp, 'outside.png');
    writeFileSync(target, 'old events');
    mkdirSync(join(f.home, 'system/icons'), { recursive: true });
    symlinkSync(target, join(f.home, 'system/icons/events.png'));
    f.save();
    f.sync();
    expect(lstatSync(join(f.home, 'system/icons/events.png')).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('old events');
  });

  it.each([
    ['missing', null],
    ['corrupt JSON', '{not json'],
    ['unsafe icon name', JSON.stringify({ version: 1, icons: { '../events.png': [hash('old events')] } })],
    ['non-hex hash', JSON.stringify({ version: 1, icons: { 'events.png': ['old events'] } })],
    ['unknown version', JSON.stringify({ version: 2, icons: { 'events.png': [hash('old events')] } })],
  ])('fails closed when the shipped manifest is %s', (_label, manifest) => {
    const f = fixture(engine);
    f.icon('events.png', 'new events', ['old events']);
    f.write(f.home, 'system/icons/events.png', 'old events');
    f.save(manifest ?? undefined);
    if (manifest === null) rmSync(join(f.template, '.shipped-icons.json'));
    f.sync();
    expect(f.homeIcon('events.png').toString()).toBe('old events');
  });

  it('keeps an owner-selected SVG by not adding a bundled PNG of the same name', () => {
    const f = fixture(engine);
    f.icon('notes.png', 'bundled png');
    f.icon('notes.svg', '<svg>bundled</svg>');
    f.write(f.home, 'system/icons/notes.svg', '<svg>owner</svg>');
    f.save();
    f.sync();
    expect(existsSync(join(f.home, 'system/icons/notes.png'))).toBe(false);
    expect(f.homeIcon('notes.svg').toString()).toBe('<svg>owner</svg>');
  });
});

describe('shipped icon manifest (home/.shipped-icons.json)', () => {
  const currentIcons = readdirSync(realIcons).filter((name) => /^[a-z0-9][a-z0-9-]{0,63}\.(png|svg)$/.test(name)).sort();

  it('lists the current hash of every template icon (rerun scripts/generate-shipped-icons-manifest.mjs)', () => {
    expect(realManifest.version).toBe(1);
    expect(Object.keys(realManifest.icons).sort()).toEqual(currentIcons);
    const missing = currentIcons.filter((name) => !realManifest.icons[name].includes(hash(readFileSync(join(realIcons, name)))));
    expect(missing).toEqual([]);
  });

  it('records the pre-8b6df687a7 white-square versions of the five ENG-763 icons', () => {
    for (const [name, oldHash] of Object.entries(eng763OldHashes)) expect(realManifest.icons[name]).toContain(oldHash);
  });

  it('is never part of the synced template set', () => {
    const temp = mkdtempSync(join(tmpdir(), 'matrix-shipped-icons-manifest-'));
    temporaryRoots.push(temp);
    writeFileSync(join(temp, '.shipped-icons.json'), '{}');
    writeFileSync(join(temp, 'keep.txt'), 'yes');
    expect(Object.keys(generateTemplateManifest(temp))).toEqual(['keep.txt']);
  });
});
