import { execFile } from "node:child_process";
import type { BigIntStats } from "node:fs";
import { promisify } from "node:util";
import { LocalFolderReadError } from "./local-folder-files";

// Darwin's descriptor filesystem cannot serve child paths the way Linux procfs can.
// This fixed system helper uses stat, readdir and fchdir on the same opened handle.
const ENUMERATE = String.raw`
use strict;
use warnings;
use bytes;
use Fcntl qw(S_ISDIR S_ISREG);
my ($path, $dev, $ino, $limit) = @ARGV;
opendir(my $directory, $path) or exit 3;
my @opened = stat($directory);
exit 4 unless @opened && S_ISDIR($opened[2]) && "$opened[0]" eq $dev && "$opened[1]" eq $ino;
chdir($directory) or exit 5;
my $scanned = 0;
while (defined(my $name = readdir($directory))) {
  next if $name eq "." || $name eq "..";
  if (++$scanned > $limit) { print "C\0"; exit 0; }
  next if length($name) > 1024;
  my @entry = lstat($name);
  next unless @entry;
  if (S_ISDIR($entry[2])) { print "D", $name, "\0"; }
  elsif (S_ISREG($entry[2])) { print "F", $name, "\0"; }
}
print "E\0";
`;

const exec = promisify(execFile);

export async function scanDarwinLocalDirectory(path: string, info: BigIntStats, limit: number, signal: AbortSignal) {
  let output: Buffer;
  try {
    ({ stdout: output } = await exec("/usr/bin/perl", ["-T", "-e", ENUMERATE, "--", path, String(info.dev), String(info.ino), String(limit)], {
      signal, timeout: 5000, maxBuffer: 8 * 1024 * 1024, encoding: "buffer", env: { LC_ALL: "C", PATH: "/usr/bin:/bin" },
    }));
  } catch (error: unknown) {
    signal.throwIfAborted();
    if (error instanceof Error && "code" in error && error.code === 4) throw new LocalFolderReadError("target_changed");
    throw error;
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries: { name: string; isDir: boolean }[] = [];
  let offset = 0;
  while (offset < output.length) {
    signal.throwIfAborted();
    const end = output.indexOf(0, offset);
    if (end < 0 || entries.length > limit) break;
    const record = output.subarray(offset, end);
    const kind = record[0];
    offset = end + 1;
    if (record.length === 1 && offset === output.length && (kind === 67 || kind === 69)) return { entries, capped: kind === 67 };
    if (record.length < 2 || (kind !== 68 && kind !== 70)) break;
    try { entries.push({ name: decoder.decode(record.subarray(1)), isDir: kind === 68 }); }
    catch (error: unknown) { if (!(error instanceof TypeError)) throw error; }
  }
  throw new LocalFolderReadError("unavailable");
}
