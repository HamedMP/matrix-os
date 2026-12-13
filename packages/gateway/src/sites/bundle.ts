/** Collect public assets without following links. */
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath, type FileHandle } from 'node:fs/promises';
import { extname, join, relative, resolve, sep } from 'node:path';
import { SITE_MAX_BUNDLE_BYTES, SITE_MAX_FILES, SiteAssetPathSchema } from '@matrix-os/contracts';
import { isFsError, isSupportedGalleryComponent, pinDirectory, type PinnedDirectory } from '../app-gallery/pinned-directory.js';
import { resolveWithinHome } from '../path-security.js';

const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.otf': 'font/otf', '.txt': 'text/plain', '.wasm': 'application/wasm',
};
const PRIVATE_NAME = /^(?:node_modules|env|secrets?|credentials?|matrix\.json|package(?:-lock)?\.json|pnpm-lock\.yaml)$/i;
const PRIVATE_EXTENSION = /\.(?:map|env|sql|log|ts|tsx|jsx|pem|key)$/i;
const PRIVATE_PREFIX = /^(?:secrets?|credentials?|env|database|dump|backup)(?:[._-]|$)/i;

export interface SiteFile { path: string; contentType: string; body: string }

function isPrivateName(name: string): boolean {
  return name.startsWith('.') || PRIVATE_NAME.test(name) || PRIVATE_EXTENSION.test(name) || PRIVATE_PREFIX.test(name);
}

/** Reads a regular file of at most `budget` bytes; a file that grows while being read is refused. */
async function readBounded(handle: FileHandle, budget: number): Promise<Buffer> {
  const current = await handle.stat();
  if (!current.isFile() || current.size > budget) throw new Error('Public build too large');
  const buffer = Buffer.alloc(current.size + 1);
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
    if (!bytesRead) break;
    offset += bytesRead;
  }
  if (offset > current.size) throw new Error('Public build changed during collection');
  return buffer.subarray(0, offset);
}

function assertPublicContent(contentType: string, bytes: Buffer): void {
  const text = contentType.startsWith('text/') || contentType === 'application/json' ? bytes.toString('utf8') : '';
  if (contentType === 'text/javascript' && /sourceMappingURL\s*=/.test(text)) throw new Error('Unsafe public build artifact');
  if (contentType === 'text/html' && /(?:src|href)\s*=\s*["']\/(?!\/)/i.test(text)) throw new Error('App needs a public build');
  // High-confidence credential patterns cannot be approved by publishing an asset.
  if (/(?:sk-(?:ant-|proj-)[A-Za-z0-9_-]{20,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|postgres(?:ql)?:\/\/[^\s"']+)/.test(text)) {
    throw new Error('Unsafe public build artifact');
  }
}

/** Collects the output of a build that just ran. A Store install publishes through collectStoreReleaseFiles. */
export async function collectSiteFiles(appDir: string, output: string): Promise<SiteFile[]> {
  const root = resolve(appDir);
  const artifactDir = resolveWithinHome(root, output);
  if (!artifactDir || artifactDir === root || output.split(/[\\/]/).some(part => part === '..' || part.startsWith('.'))) {
    throw new Error('Unsafe public build output');
  }
  let candidate = root;
  for (const component of relative(root, artifactDir).split(sep)) {
    candidate = join(candidate, component);
    if (!(await lstat(candidate)).isDirectory()) throw new Error('Unsafe public build output');
  }
  if (!(await realpath(artifactDir)).startsWith((await realpath(root)) + sep)) {
    throw new Error('Unsafe public build output');
  }

  const files: SiteFile[] = [];
  let total = 0;
  let visited = 0;
  async function walk(dir: string, prefix = '', depth = 0): Promise<void> {
    if (depth > 16) throw new Error('Public build too large');
    for await (const entry of await opendir(dir)) {
      if (++visited > 1000) throw new Error('Public build too large');
      const name = entry.name;
      const path = resolveWithinHome(dir, name);
      if (!path || isPrivateName(name) || /^src$/i.test(name)) throw new Error('Unsafe public build artifact');
      const info = await lstat(path);
      const filePath = prefix + name;
      if (info.isSymbolicLink()) throw new Error('Unsafe public build artifact');
      if (info.isDirectory()) {
        await walk(path, filePath + '/', depth + 1);
        continue;
      }

      const contentType = TYPES[extname(name).toLowerCase()];
      if (!info.isFile() || !contentType || files.length >= SITE_MAX_FILES || info.size > SITE_MAX_BUNDLE_BYTES - total) {
        throw new Error('Public build too large or unsupported');
      }
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let bytes: Buffer;
      try { bytes = await readBounded(handle, SITE_MAX_BUNDLE_BYTES - total); }
      finally { await handle.close(); }
      total += bytes.length;
      assertPublicContent(contentType, bytes);
      files.push({ path: filePath, contentType, body: bytes.toString('base64') });
    }
  }

  await walk(artifactDir);
  if (!files.some(file => file.path === 'index.html')) throw new Error('Public build requires index.html');
  return files;
}

/** A Store release has no verified asset list, or the app's files no longer match it. */
export class UnverifiedAssetsError extends Error {
  constructor(reason: string) { super(`Store release assets are not verified: ${reason}`); this.name = 'UnverifiedAssetsError'; }
}

export interface StoreReleaseAsset { path: string; source: string; sha256: string; contentType: string }

/**
 * The public files of a Store release, from the hashes its install recorded. `output` is the build
 * folder of a prebuilt app, or null for a static app served from its root. The app folder is never
 * listed, so a file the owner added after the install is not part of the result.
 */
export function storeReleaseAssets(recorded: Readonly<Record<string, string>>, output: string | null): StoreReleaseAsset[] {
  const assets: StoreReleaseAsset[] = [];
  for (const [source, sha256] of Object.entries(recorded)) {
    if (output !== null && !source.startsWith(output + '/')) continue;
    const path = output === null ? source : source.slice(output.length + 1);
    const names = path.split('/');
    const contentType = TYPES[extname(path).toLowerCase()];
    const isPublic = names.every(name => isSupportedGalleryComponent(name) && !isPrivateName(name) && (output === null || !/^src$/i.test(name)))
      && SiteAssetPathSchema.safeParse(path).success && contentType !== undefined;
    if (!isPublic) {
      // A static app keeps its manifest and other private files beside the public ones.
      if (output === null) continue;
      throw new Error('Unsafe public build artifact');
    }
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new UnverifiedAssetsError('record');
    assets.push({ path, source, sha256, contentType });
  }
  if (assets.length > SITE_MAX_FILES) throw new Error('Public build too large');
  if (!assets.some(asset => asset.path === 'index.html')) throw new Error('Public build requires index.html');
  return assets;
}

/**
 * Reads exactly the release's assets and checks each against its recorded hash. A missing, linked
 * or edited file refuses the whole publish: it is no longer the release the Store verified.
 */
export async function collectStoreReleaseFiles(appDir: string, assets: readonly StoreReleaseAsset[]): Promise<SiteFile[]> {
  const files: SiteFile[] = [];
  let total = 0;
  // Pinned directories never re-resolve a path, so a link swapped in for a folder is not followed.
  const root = await pinDirectory(resolve(appDir));
  try {
    for (const asset of assets) {
      const names = asset.source.split('/');
      const pinned: PinnedDirectory[] = [];
      let bytes: Buffer;
      try {
        let dir = root;
        for (const name of names.slice(0, -1)) { dir = await dir.child(name); pinned.push(dir); }
        const handle = await dir.openFile(names.at(-1)!, constants.O_RDONLY | constants.O_NONBLOCK);
        try { bytes = await readBounded(handle, SITE_MAX_BUNDLE_BYTES - total); }
        finally { await handle.close(); }
      } catch (error) {
        if (['ENOENT', 'ENOTDIR', 'ELOOP'].some(code => isFsError(error, code))) throw new UnverifiedAssetsError('missing');
        throw error;
      } finally { for (const dir of pinned) await dir.close(); }
      if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) throw new UnverifiedAssetsError('changed');
      total += bytes.length;
      assertPublicContent(asset.contentType, bytes);
      files.push({ path: asset.path, contentType: asset.contentType, body: bytes.toString('base64') });
    }
  } finally { await root.close(); }
  return files;
}
