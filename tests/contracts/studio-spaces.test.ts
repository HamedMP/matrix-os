import { describe, expect, it } from 'vitest';
import {
  StudioSpaceCreateInputSchema, StudioSpaceItemSchema, StudioSpaceSchema, studioRepoKeyFromRemote, studioSpaceIntakeRules, studioSpaceMembershipProvenance,
} from '@matrix-os/contracts/studio';

const primary = { kind: 'runtime', runtimeSlot: 'primary' } as const;
const laptop = { kind: 'runtime', runtimeSlot: 'laptop' } as const;
const ref = { workspaceId: `tws_${'a'.repeat(32)}`, tabId: `tt_${'a'.repeat(32)}`, incarnation: `ti_${'a'.repeat(32)}` };
const pane = { kind: 'terminal', computer: laptop, ...ref } as const;
const repoKey = 'github.com/owner/factory';
const folder = { computer: primary, path: 'projects/factory' };
const space = StudioSpaceSchema.parse({
  id: '589f4cec-04b4-45be-a9c2-7b6dc35546b9', revision: 1, name: 'Factory', color: null, placement: { kind: 'all' },
  linkedProject: { folder, repoKey }, source: { kind: 'created' }, pinned: false, updatedAt: '2026-12-11T13:00:00.000Z',
});

describe('Studio space intake', () => {
  it('uses the same repository key for supported checkout origins and omits credential-bearing URLs', () => {
    expect(studioRepoKeyFromRemote('git@github.com:Owner/Factory.git')).toBe(repoKey);
    expect(studioRepoKeyFromRemote('https://github.com/owner/factory.git')).toBe(repoKey);
    expect(studioRepoKeyFromRemote('ssh://git@git.example/Group/Repo.git')).toBe('git.example/Group/Repo');
    expect(studioRepoKeyFromRemote('https://token@github.com/owner/factory.git')).toBeUndefined();
    expect(studioRepoKeyFromRemote('file:///path/to/repo')).toBeUndefined();
    expect(studioRepoKeyFromRemote('https://github.com/owner/factory.git?token=private')).toBeUndefined();
  });
  it('uses a matching terminal launch and repo identity across computers', () => {
    expect(studioSpaceIntakeRules(space)).toEqual(['repo-rule', 'by-hand']);
    const launch = { item: pane, folder: { computer: laptop, path: 'worktrees/factory' }, repoKey };
    expect(studioSpaceMembershipProvenance(space, pane, { launch })).toEqual(['repo-rule']);
    expect(studioSpaceMembershipProvenance(space, pane, { launch: { ...launch, repoKey: undefined } })).toEqual([]);
    const reused = { ...pane, incarnation: `ti_${'b'.repeat(32)}` };
    expect(studioSpaceMembershipProvenance(space, reused, { launch })).toEqual([]);
    const bound = { ...space, placement: { kind: 'computer' as const, computer: primary } };
    expect(studioSpaceMembershipProvenance(bound, pane, { launch })).toEqual([]);
  });

  it('matches exact folder boundaries and preserves explicit removal', () => {
    const item = { ...pane, computer: primary };
    const launch = { item, folder: { ...folder, path: 'projects/factory/work' } };
    expect(studioSpaceMembershipProvenance(space, item, { launch })).toEqual(['repo-rule']);
    expect(studioSpaceMembershipProvenance(space, item, { launch: { ...launch, folder: { ...folder, path: 'projects/factory-old' } } })).toEqual([]);
    expect(studioSpaceMembershipProvenance(space, item, { launch, manual: { spaceId: space.id, item, present: false } })).toEqual([]);
    expect(studioSpaceMembershipProvenance(space, item, { manual: { spaceId: space.id, item, present: true } })).toEqual(['by-hand']);
  });

  it('uses an exact typed Herdr binding and refuses noncanonical folder or SSH pane references', () => {
    const source = { kind: 'herdr', session: 'default', spaceId: 'ws_1', computer: laptop } as const;
    const adopted = { ...space, linkedProject: null, source };
    expect(studioSpaceMembershipProvenance(adopted, pane, { herdr: { item: pane, source } })).toEqual(['herdr']);
    expect(studioSpaceMembershipProvenance(adopted, pane, { herdr: { item: pane, source: { ...source, session: 'other' } } })).toEqual([]);
    expect(StudioSpaceCreateInputSchema.safeParse({
      requestId: space.id, name: 'Factory', linkedProject: { folder: { ...folder, path: 'projects/../private' } },
    }).success).toBe(false);
    expect(StudioSpaceItemSchema.safeParse({
      kind: 'native-terminal', address: 'ci/t1', createdAtMs: 1,
      computer: { kind: 'native', deviceId: space.id, sshHost: 'other' },
    }).success).toBe(false);
  });
});
