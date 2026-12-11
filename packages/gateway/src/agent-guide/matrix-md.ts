import { lstat, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { SidebarUiConfigV2Schema, UI_CONFIG_SURFACES, UiConfigSchemas } from "@matrix-os/contracts/studio";

/**
 * ~/matrix.md (composable UI, Hamed 14:0x): the guide every agent on this computer reads to change
 * Matrix's UI safely. Rewritten by the gateway on every start from the schemas, so it never goes
 * stale; the owner's own notes live in ~/matrix.local.md, which is created once and never touched
 * again. A test fails if a schema key or `matrix ui` verb is missing here.
 */
const KEY_NOTES: Record<string, string> = {
  groupBy: "how rows group: space | project | computer | status | folder",
  thenBy: "subgroups inside a group: status (Needs you · Running · Idle · Done) | folder | none",
  sections: "ordered sidebar sections. Version 2 supports custom sections with a stable id, title and declarative filter",
  density: "sidebar version 2 row spacing: compact | comfortable",
  style: "sidebar version 2 space marks: {\"spaceMark\": \"color\" | \"star\"}",
  layout: "sidebar version 2 pane split: {\"split\": <integer percent from 20 to 80>}",
  decorations: "row details on/off: agentIcon, status, meta, badges, treeLines (booleans; merged)",
  pins: "pinned rows [{\"kind\": terminal|space|project|folder|computer, \"id\": <row key>}], at most 64",
  favourites: "favourite rows, same shape as pins, at most 64",
  idleShelfDays: "days without activity before a done row settles out of Done (1-30, default 7)",
  order: "rail items in order (ids like apps, team, brain; Studio/More/Settings are fixed)",
  hidden: "items not shown (rail item ids, or status-bar segment ids)",
  pinned: "pinned tab keys",
  left: "status-bar segment ids on the left, in order",
  right: "status-bar segment ids on the right, in order",
};

function surfaceSection(surface: (typeof UI_CONFIG_SURFACES)[number]): string {
  const schema = surface === "sidebar" ? SidebarUiConfigV2Schema : UiConfigSchemas[surface];
  const keys = Object.keys(schema.shape).filter((key) => key !== "version" && key !== "revision");
  return [`### \`${surface}\``, "", ...keys.map((key) => `- \`${key}\`: ${KEY_NOTES[key] ?? "see `matrix ui get " + surface + "`"}`), ""].join("\n");
}

export function renderMatrixAgentGuide(): string {
  return [
    "# Matrix: guide for agents",
    "",
    "Rewritten by Matrix on every start; edits here are lost. Put your own notes in `~/matrix.local.md`.",
    "",
    "## Changing the Studio UI",
    "",
    "The sidebar, rail, tabs and status bar render from one config per surface. It follows the owner's account across",
    "computers and devices, and every change can be undone. Change it only through `matrix ui` (never by guessing files):",
    "",
    "- `matrix ui get <surface>`: print the current config (JSON, with its `revision`).",
    "- `matrix ui diff sidebar '<json>'`: preview a patch and print the `baseRevision` without writing.",
    "- `matrix ui set <surface> <key> <value>`: set one key; values are JSON when they parse (`true`, `7`, `[\"a\"]`).",
    "- `matrix ui patch <surface> '<json>'`: change several keys at once; arrays replace whole.",
    "- `matrix ui undo <surface>`: undo the latest change (the last 50 are kept).",
    "- `matrix ui reset <surface>`: back to the defaults.",
    "",
    "For custom sidebar sections, density, style and split, add `--sidebar-config-version 2` to the sidebar command.",
    "Use the same version for the preview and write.",
    "Pass the preview revision with `--base-revision` when applying it. If the revision is stale, show a fresh diff before applying.",
    "After a change, tell the person what changed and give them `matrix ui undo <surface> --base-revision <revision>`",
    "using the revision printed by the accepted change. Use the same flag to pin a reset to a reviewed revision.",
    "",
    "Examples: \"group the sidebar by status\" → `matrix ui set sidebar groupBy status`; \"no subheaders\" →",
    "`matrix ui set sidebar thenBy none`; \"pin this space\" → `matrix ui get sidebar`, then `matrix ui patch sidebar`",
    "with `pins` extended by the space's row key.",
    "",
    "## Surfaces and keys",
    "",
    ...UI_CONFIG_SURFACES.map(surfaceSection),
  ].join("\n");
}

const LOCAL_TEMPLATE = "# My notes for agents\n\nMatrix never changes this file. Agents read it after ~/matrix.md.\n";

/** Writes ~/matrix.md atomically (never through a symlink) and seeds ~/matrix.local.md once. */
export async function writeMatrixAgentGuide(homePath: string): Promise<void> {
  const target = join(homePath, "matrix.md");
  const existing = await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  // A symlink (or anything not a plain file) is replaced, never followed.
  if (existing && !existing.isFile()) await rm(target, { force: true });
  const temp = join(homePath, `.matrix.md.${randomBytes(6).toString("hex")}.tmp`);
  try {
    await writeFile(temp, renderMatrixAgentGuide(), { encoding: "utf8", mode: 0o644, flag: "wx" });
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
  try {
    await writeFile(join(homePath, "matrix.local.md"), LOCAL_TEMPLATE, { encoding: "utf8", mode: 0o644, flag: "wx" });
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}
