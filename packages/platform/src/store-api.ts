import { Hono } from 'hono';
import type { PlatformDB } from './db.js';
import {
  getAppBySlug,
  listApps,
  searchApps,
  listCategories,
} from './app-registry.js';

const MAX_STORE_LIMIT = 100;

export function createStoreApi(db: PlatformDB): Hono {
  const api = new Hono();

  api.get('/apps', async (c) => {
    const category = c.req.query('category');
    const authorId = c.req.query('author');
    const sort = c.req.query('sort') as 'new' | 'popular' | 'rated' | undefined;
    const limit = Math.min(Math.max(Number(c.req.query('limit')) || 50, 1), MAX_STORE_LIMIT);
    const offset = Number(c.req.query('offset')) || 0;

    const result = await listApps(db, {
      category,
      authorId,
      publicOnly: true,
      sort: sort ?? 'new',
      limit,
      offset,
    });

    return c.json(result);
  });

  api.get('/apps/search', async (c) => {
    const q = c.req.query('q');
    if (!q) {
      return c.json({ error: 'Query parameter "q" is required' }, 400);
    }

    const results = await searchApps(db, q);
    return c.json({ results });
  });

  api.get('/apps/:author/:slug', async (c) => {
    const author = c.req.param('author');
    const slug = c.req.param('slug');

    const app = await getAppBySlug(db, author, slug);
    if (!app) {
      return c.json({ error: 'App not found' }, 404);
    }

    return c.json(app);
  });

  // Spec 2786 S-A1: the unauthenticated POST /apps, /apps/:id/rate and /apps/:id/install
  // handlers took author and user ids from the body. They are gone; the Store lives at /api/store/v2.

  api.get('/categories', async (c) => {
    const categories = await listCategories(db);
    return c.json(categories);
  });

  return api;
}
