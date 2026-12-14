import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

function extractFilesBlock(text) {
  const match = text.match(/^files:\n([\s\S]*?)(?=^[A-Za-z0-9_-]+:|(?![\s\S]))/m);
  if (!match) return [];
  const block = match[1];
  return block
    .split(/\n(?=  - url: )/)
    .map((entry) => entry.trimEnd())
    .filter((entry) => entry.trim().length > 0);
}

// electron-updater skips an update when os.release() (the Darwin version) is
// below the manifest's minimumSystemVersion. electron-builder only writes the
// macOS floor into Info.plist, so publish it here: macOS 11+ major N is Darwin N + 9.
async function darwinMinimumSystemVersion() {
  const config = await readFile(new URL("../../../desktop/electron-builder.yml", import.meta.url), "utf8");
  const macBlock = config.match(/^mac:\n((?:[ \t]+.*\n|\n)*)/m)?.[1] ?? "";
  const macos = macBlock.match(/^  minimumSystemVersion:\s*["']?(\d+)(?:\.\d+)*["']?\s*$/m)?.[1];
  const major = Number(macos);
  if (!Number.isInteger(major) || major < 11) {
    throw new Error("desktop/electron-builder.yml must set mac.minimumSystemVersion to macOS 11 or later");
  }
  return `${major + 9}.0.0`;
}

function withoutTopLevelKey(text, key) {
  return text.replace(new RegExp(`^${key}:.*\\n?`, "m"), "");
}

function withoutFilesBlock(text) {
  return text.replace(/^files:\n[\s\S]*?(?=^[A-Za-z0-9_-]+:|(?![\s\S]))/m, "");
}

const directory = process.env.INPUT_DIRECTORY;
const output = process.env.INPUT_OUTPUT || "latest-mac.yml";
const channel = process.env.INPUT_CHANNEL || "";

if (!directory) {
  throw new Error("directory input is required");
}

const names = await readdir(directory);
let manifestNames = names
  .filter((name) => {
    if (channel) return name.endsWith(`-${channel}-mac.yml`);
    return /^(arm64|x64)-mac\.yml$/.test(name);
  })
  .sort((a, b) => a.localeCompare(b));

if (channel && manifestNames.length === 0) {
  manifestNames = names.filter((name) => /^(arm64|x64)-mac\.yml$/.test(name)).sort((a, b) => a.localeCompare(b));
  console.log(`no ${channel} mac manifests found; falling back to architecture mac manifests`);
}

if (manifestNames.length < 2) {
  throw new Error(`expected at least 2 mac manifests in ${directory}, found ${manifestNames.length}`);
}

const manifests = await Promise.all(
  manifestNames.map(async (name) => ({
    name,
    text: await readFile(join(directory, name), "utf8"),
  })),
);

const files = [];
for (const manifest of manifests) {
  for (const entry of extractFilesBlock(manifest.text)) {
    const url = entry.match(/^\s*-\s+url:\s+(.+)$/m)?.[1]?.trim();
    if (url && !files.some((file) => file.includes(`url: ${url}`))) {
      files.push(entry);
    }
  }
}

if (files.length === 0) {
  throw new Error(`no files entries found in ${manifestNames.join(", ")}`);
}

const base = manifests[0].text;
const minimumSystemVersion = await darwinMinimumSystemVersion();
const rest = withoutTopLevelKey(withoutFilesBlock(base), "minimumSystemVersion").trimStart().trimEnd();
const merged = `files:\n${files.join("\n")}\n${rest ? `${rest}\n` : ""}minimumSystemVersion: ${minimumSystemVersion}\n`;

await writeFile(join(directory, output), merged);
console.log(`wrote ${output} with ${files.length} files`);
