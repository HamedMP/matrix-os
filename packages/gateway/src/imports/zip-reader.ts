/**
 * A bounded reader for one staged ZIP archive on the owner's disk (spec 2793
 * D2). It reads the central directory, refuses encrypted, unsupported,
 * absolute or escaping entries, and inflates one entry at a time with byte
 * caps, so a zip bomb fails as `import_too_large` instead of filling memory.
 * Declared sizes are checked up front and enforced again while inflating.
 */
import { open, type FileHandle } from 'node:fs/promises';
import { createInflateRaw } from 'node:zlib';
import { Readable, Transform, type TransformCallback } from 'node:stream';
import { CHATGPT_EXPORT_LIMITS, ChatGptExportError } from '@matrix-os/contracts/growth';

export interface ZipEntry {
  name: string;
  method: 0 | 8;
  compressedSize: number;
  size: number;
  localHeaderOffset: number;
}

export interface ZipArchive {
  entries: ZipEntry[];
  /** Streams one entry's bytes, failing past its declared size or the archive budget. */
  stream(entry: ZipEntry): Promise<Readable>;
  close(): Promise<void>;
}

export interface ZipLimits {
  maxArchiveBytes: number;
  maxEntries: number;
  maxInflatedBytes: number;
  maxInflateRatio: number;
}

const DEFAULT_LIMITS: ZipLimits = {
  maxArchiveBytes: CHATGPT_EXPORT_LIMITS.maxArchiveBytes,
  maxEntries: CHATGPT_EXPORT_LIMITS.maxEntries,
  maxInflatedBytes: CHATGPT_EXPORT_LIMITS.maxInflatedBytes,
  maxInflateRatio: CHATGPT_EXPORT_LIMITS.maxInflateRatio,
};

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_EOCD_SEARCH = 22 + 0xffff;

const invalid = (detail: string) => new ChatGptExportError('import_invalid_archive', detail);

async function readAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  if (bytesRead !== length) throw invalid('truncated archive');
  return buffer;
}

/** Entry names must stay inside the archive: no absolute paths, drive letters, `..` or NUL. */
export function isSafeEntryName(name: string): boolean {
  if (!name || name.length > 1024 || name.includes('\0') || name.includes('\\')) return false;
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false;
  return !name.split('/').some((segment) => segment === '..');
}

function bigToNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw invalid('size out of range');
  return Number(value);
}

async function findDirectory(handle: FileHandle, fileSize: number): Promise<{ count: number; offset: number; size: number }> {
  const searchLength = Math.min(fileSize, MAX_EOCD_SEARCH);
  if (searchLength < 22) throw invalid('not a zip archive');
  const tail = await readAt(handle, fileSize - searchLength, searchLength);
  let at = -1;
  for (let index = tail.length - 22; index >= 0; index -= 1) {
    if (tail.readUInt32LE(index) === EOCD) { at = index; break; }
  }
  if (at < 0) throw invalid('not a zip archive');
  let count = tail.readUInt16LE(at + 10);
  let size = tail.readUInt32LE(at + 12);
  let offset = tail.readUInt32LE(at + 16);
  if (tail.readUInt16LE(at + 4) !== 0 || tail.readUInt16LE(at + 6) !== 0) throw invalid('multi-disk archive');
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    const locatorAt = at - 20;
    if (locatorAt < 0 || tail.readUInt32LE(locatorAt) !== ZIP64_LOCATOR) throw invalid('zip64 locator');
    const recordOffset = bigToNumber(tail.readBigUInt64LE(locatorAt + 8));
    const record = await readAt(handle, recordOffset, 56);
    if (record.readUInt32LE(0) !== ZIP64_EOCD) throw invalid('zip64 record');
    count = bigToNumber(record.readBigUInt64LE(32));
    size = bigToNumber(record.readBigUInt64LE(40));
    offset = bigToNumber(record.readBigUInt64LE(48));
  }
  if (offset + size > fileSize) throw invalid('directory out of range');
  return { count, offset, size };
}

function parseDirectory(directory: Buffer, count: number, fileSize: number, limits: ZipLimits): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let at = 0;
  let declaredTotal = 0;
  const budget = Math.min(limits.maxInflatedBytes, fileSize * limits.maxInflateRatio);
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > directory.length || directory.readUInt32LE(at) !== CENTRAL) throw invalid('central directory');
    const flags = directory.readUInt16LE(at + 8);
    const method = directory.readUInt16LE(at + 10);
    let compressedSize = directory.readUInt32LE(at + 20);
    let size = directory.readUInt32LE(at + 24);
    const nameLength = directory.readUInt16LE(at + 28);
    const extraLength = directory.readUInt16LE(at + 30);
    const commentLength = directory.readUInt16LE(at + 32);
    let localHeaderOffset = directory.readUInt32LE(at + 42);
    const end = at + 46 + nameLength + extraLength + commentLength;
    if (end > directory.length) throw invalid('central directory');
    const name = directory.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    // Zip64 extra field (0x0001): only the fields that overflowed, in this order.
    let extraAt = at + 46 + nameLength;
    const extraEnd = extraAt + extraLength;
    while (extraAt + 4 <= extraEnd) {
      const id = directory.readUInt16LE(extraAt);
      const length = directory.readUInt16LE(extraAt + 2);
      if (id === 0x0001) {
        let field = extraAt + 4;
        const take = () => {
          if (field + 8 > extraAt + 4 + length) throw invalid('zip64 extra');
          const value = bigToNumber(directory.readBigUInt64LE(field));
          field += 8;
          return value;
        };
        if (size === 0xffffffff) size = take();
        if (compressedSize === 0xffffffff) compressedSize = take();
        if (localHeaderOffset === 0xffffffff) localHeaderOffset = take();
      }
      extraAt += 4 + length;
    }
    at = end;
    if (name.endsWith('/')) continue;
    if (!isSafeEntryName(name)) throw invalid('entry path');
    if (flags & 0x1) throw invalid('encrypted entry');
    if (method !== 0 && method !== 8) throw invalid('compression method');
    if (method === 0 && size !== compressedSize) throw invalid('stored entry size');
    if (localHeaderOffset + compressedSize > fileSize) throw invalid('entry out of range');
    declaredTotal += size;
    if (declaredTotal > budget) throw new ChatGptExportError('import_too_large', 'inflated size');
    entries.push({ name, method, compressedSize, size, localHeaderOffset });
  }
  return entries;
}

/** Fails the stream once more than `max` bytes pass through. */
function byteCap(max: number, onBytes: (count: number) => void): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback: TransformCallback) {
      seen += chunk.length;
      onBytes(chunk.length);
      if (seen > max) {
        callback(new ChatGptExportError('import_too_large', 'entry larger than declared'));
        return;
      }
      callback(null, chunk);
    },
  });
}

export async function openZipArchive(path: string, overrides: Partial<ZipLimits> = {}): Promise<ZipArchive> {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  const handle = await open(path, 'r');
  try {
    const { size: fileSize } = await handle.stat();
    if (fileSize > limits.maxArchiveBytes) throw new ChatGptExportError('import_too_large', 'archive size');
    const { count, offset, size } = await findDirectory(handle, fileSize);
    if (count > limits.maxEntries) throw new ChatGptExportError('import_too_large', 'entry count');
    const entries = parseDirectory(await readAt(handle, offset, size), count, fileSize, limits);
    let inflated = 0;
    const budget = Math.min(limits.maxInflatedBytes, fileSize * limits.maxInflateRatio);
    return {
      entries,
      async stream(entry) {
        const local = await readAt(handle, entry.localHeaderOffset, 30);
        if (local.readUInt32LE(0) !== LOCAL) throw invalid('local header');
        const dataAt = entry.localHeaderOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
        if (dataAt + entry.compressedSize > fileSize) throw invalid('entry out of range');
        const raw = Readable.from(readRange(handle, dataAt, entry.compressedSize));
        const cap = byteCap(entry.size, (count) => {
          inflated += count;
          if (inflated > budget) cap.destroy(new ChatGptExportError('import_too_large', 'inflated size'));
        });
        const source = entry.method === 8 ? raw.pipe(createInflateRaw()) : raw;
        source.on('error', (error: unknown) => cap.destroy(error instanceof ChatGptExportError ? error : invalid('corrupt entry')));
        return source.pipe(cap);
      },
      async close() { await handle.close(); },
    };
  } catch (error: unknown) {
    await handle.close();
    throw error;
  }
}

async function* readRange(handle: FileHandle, start: number, length: number): AsyncGenerator<Buffer> {
  const chunkSize = 1024 * 1024;
  let position = start;
  const end = start + length;
  while (position < end) {
    const take = Math.min(chunkSize, end - position);
    const buffer = Buffer.alloc(take);
    const { bytesRead } = await handle.read(buffer, 0, take, position);
    if (bytesRead === 0) throw invalid('truncated entry');
    position += bytesRead;
    yield bytesRead === take ? buffer : buffer.subarray(0, bytesRead);
  }
}
