/** Collect public assets without following links. */
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { extname, join, relative, resolve, sep } from 'node:path';
import { SITE_MAX_BUNDLE_BYTES, SITE_MAX_FILES, SiteAssetPathSchema } from '@matrix-os/contracts';
import { isSupportedGalleryComponent, pinDirectory, type PinnedDirectory } from '../app-gallery/pinned-directory.js';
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

/** A null output selects the root of an installed static Store app. */
export async function collectSiteFiles(appDir: string, output: string | null): Promise<SiteFile[]> {
  const root = resolve(appDir);
  const fromStaticRoot = output === null;
  let artifactDir = root;
  if (output !== null) {
    const dist = resolveWithinHome(root, output);
    if (!dist || dist === root || output.split(/[\\/]/).some(part => part === '..' || part.startsWith('.'))) {
      throw new Error('Unsafe public build output');
    }
    let candidate = root;
    for (const component of relative(root, dist).split(sep)) {
      candidate = join(candidate, component);
      if (!(await lstat(candidate)).isDirectory()) throw new Error('Unsafe public build output');
    }
    if (!(await realpath(dist)).startsWith((await realpath(root)) + sep)) {
      throw new Error('Unsafe public build output');
    }
    artifactDir = dist;
  }

  const files: SiteFile[] = [];
  let total = 0;
  let visited = 0;
  async function walk(dir: string, prefix = '', depth = 0, pinned?: PinnedDirectory): Promise<void> {
    if (depth > 16) throw new Error('Public build too large');
    for await (const entry of await opendir(dir)) {
      if (++visited > 1000) throw new Error('Public build too large');
      const name = entry.name;
      const path = resolveWithinHome(dir, name);
      if (!path || name.startsWith('.') || PRIVATE_NAME.test(name) || PRIVATE_EXTENSION.test(name)
        || PRIVATE_PREFIX.test(name) || (fromStaticRoot ? !isSupportedGalleryComponent(name) : /^src$/i.test(name))) {
        if (fromStaticRoot) continue;
        throw new Error('Unsafe public build artifact');
      }
      const info = await lstat(path);
      const filePath = prefix + name;
      if (info.isSymbolicLink()) {
        if (fromStaticRoot) continue;
        throw new Error('Unsafe public build artifact');
      }
      if (info.isDirectory()) {
        if (pinned) {
          const child = await pinned.child(name);
          try { await walk(child.path, filePath + '/', depth + 1, child); }
          finally { await child.close(); }
        } else {
          await walk(path, filePath + '/', depth + 1);
        }
        continue;
      }

      const contentType = TYPES[extname(name).toLowerCase()];
      if (fromStaticRoot && (!info.isFile() || !SiteAssetPathSchema.safeParse(filePath).success)) continue;
      if (!info.isFile() || !contentType || files.length >= SITE_MAX_FILES || info.size > SITE_MAX_BUNDLE_BYTES - total) {
        throw new Error('Public build too large or unsupported');
      }
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let bytes: Buffer;
      try {
        const current = await handle.stat();
        if (!current.isFile() || current.size > SITE_MAX_BUNDLE_BYTES - total) throw new Error('Public build too large');
        const buffer = Buffer.alloc(current.size + 1);
        let offset = 0;
        while (offset < buffer.length) {
          const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        if (offset > current.size) throw new Error('Public build changed during collection');
        bytes = buffer.subarray(0, offset);
      } finally { await handle.close(); }

      total += bytes.length;
      const text = contentType.startsWith('text/') || contentType === 'application/json' ? bytes.toString('utf8') : '';
      if (contentType === 'text/javascript' && /sourceMappingURL\s*=/.test(text)) throw new Error('Unsafe public build artifact');
      if (contentType === 'text/html' && /(?:src|href)\s*=\s*["']\/(?!\/)/i.test(text)) throw new Error('App needs a public build');
      // High-confidence credential patterns cannot be approved by publishing an asset.
      if (/(?:sk-(?:ant-|proj-)[A-Za-z0-9_-]{20,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|postgres(?:ql)?:\/\/[^\s"']+)/.test(text)) {
        throw new Error('Unsafe public build artifact');
      }
      files.push({ path: filePath, contentType, body: bytes.toString('base64') });
    }
  }

  if (fromStaticRoot) {
    // Pin each directory so collection never traverses a symlink swapped in during the walk.
    const pinned = await pinDirectory(artifactDir);
    try { await walk(pinned.path, '', 0, pinned); }
    finally { await pinned.close(); }
  } else {
    await walk(artifactDir);
  }
  if (!files.some(file => file.path === 'index.html')) throw new Error('Public build requires index.html');
  return files;
}
