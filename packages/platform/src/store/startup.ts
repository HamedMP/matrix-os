import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { AppGalleryCatalogSchema } from '@matrix-os/contracts/app-gallery';
import type { PlatformDB } from '../db.js';
import { seedFirstPartyListings } from './seed-first-party.js';

// Same depth from src/store and dist/store; the platform image ships the repo's bundled home.
const BUNDLED_GALLERY = fileURLToPath(new URL('../../../../home/system/app-gallery.json', import.meta.url));

/** Seeds the Made by Matrix listings at startup. A missing catalog is logged, never fatal. */
export async function seedStoreFromBundledGallery(db: PlatformDB, path = BUNDLED_GALLERY): Promise<number> {
  let text: string;
  try { text = await readFile(path, 'utf8'); }
  catch (error) {
    console.warn('[store] bundled gallery unavailable; first-party listings not seeded', error instanceof Error ? (error as NodeJS.ErrnoException).code ?? error.name : 'UnknownError');
    return 0;
  }
  const catalog = AppGalleryCatalogSchema.parse(JSON.parse(text));
  return seedFirstPartyListings(db, catalog.apps);
}
