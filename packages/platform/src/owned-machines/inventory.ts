import { OWNED_MACHINE_LIMIT_PER_ACCOUNT } from '@matrix-os/contracts';
import type { Context } from 'hono';
import { hasVerifiedClerkBrowserSession, type ClerkAuth } from '../clerk-auth.js';
import type { PlatformDB } from '../db.js';
import type { PlatformApp } from '../platform-app-types.js';
import { listOwnedMachineLinks, toOwnedComputerSummary } from './repository.js';

export async function readOwnedComputerInventory(db: PlatformDB, owner: string, at: Date) {
  const links = await listOwnedMachineLinks(db, owner);
  return { computers: links.map(link => toOwnedComputerSummary(link, at)), limit: OWNED_MACHINE_LIMIT_PER_ACCOUNT };
}

/** A local preview can read existing inventory without configuring a Cloudflare enrollment worker. */
export function registerDevOwnedComputerInventory(app: Pick<PlatformApp, 'get'>, deps: {
  db: PlatformDB;
  owner: string;
  clerkAuth: ClerkAuth;
  noStore: (c: Context) => void;
  log: (route: string, err: unknown) => void;
}) {
  app.get('/api/auth/owned-computers', async c => {
    deps.noStore(c);
    const token = deps.clerkAuth.extractToken(c.req.header('authorization'), undefined);
    if (!token) return c.json({ error: 'Unauthorized' }, 401);
    const session = await deps.clerkAuth.verify(token);
    if (!hasVerifiedClerkBrowserSession(session, deps.owner)) return c.json({ error: 'Unauthorized' }, 401);
    try {
      return c.json(await readOwnedComputerInventory(deps.db, deps.owner, new Date()));
    } catch (error) {
      deps.log('/api/auth/owned-computers', error);
      return c.json({ error: 'Owned computers unavailable' }, 503);
    }
  });
}
