import type { FileTag } from "@matrix-os/contracts/files-api";

/**
 * Where a Files tab is looking. Encoded as one string so the back/forward history and the tab
 * params stay serializable: "folder:<path>", "recent", "trash", "tag:<color>", "shared:<id>",
 * "computer:<slot>" (a computer this Studio cannot browse yet).
 */
export type FilesLocation =
  | { kind: "folder"; path: string }
  | { kind: "recent" }
  | { kind: "trash" }
  | { kind: "tag"; tag: FileTag }
  | { kind: "shared"; id: "org" | "with-me" }
  | { kind: "computer"; slot: string };

const TAGS = new Set<string>(["red", "orange", "yellow", "green", "blue", "purple", "gray"]);

export function encodeLocation(location: FilesLocation): string {
  switch (location.kind) {
    case "folder": return `folder:${location.path}`;
    case "tag": return `tag:${location.tag}`;
    case "shared": return `shared:${location.id}`;
    case "computer": return `computer:${location.slot}`;
    default: return location.kind;
  }
}

export function decodeLocation(value: string | null | undefined): FilesLocation {
  if (!value) return { kind: "folder", path: "" };
  if (value === "recent" || value === "trash") return { kind: value };
  const at = value.indexOf(":");
  const head = at === -1 ? value : value.slice(0, at);
  const rest = at === -1 ? "" : value.slice(at + 1);
  if (head === "folder") return { kind: "folder", path: rest.replace(/^\/+/, "") };
  if (head === "tag" && TAGS.has(rest)) return { kind: "tag", tag: rest as FileTag };
  if (head === "shared" && (rest === "org" || rest === "with-me")) return { kind: "shared", id: rest };
  if (head === "computer" && /^[a-z0-9-]{1,64}$/.test(rest)) return { kind: "computer", slot: rest };
  return { kind: "folder", path: "" };
}

export const TAG_LABEL: Record<FileTag, string> = {
  red: "Red", orange: "Orange", yellow: "Yellow", green: "Green", blue: "Blue", purple: "Purple", gray: "Gray",
};

/** Tag colours as tokens (no hex): status colours where they read right, computer colours for the rest. */
export const TAG_COLOR: Record<FileTag, string> = {
  red: "var(--status-failed)",
  orange: "var(--status-needs-you)",
  yellow: "var(--computer-yellow)",
  green: "var(--status-done)",
  blue: "var(--status-info)",
  purple: "var(--computer-violet)",
  gray: "var(--status-idle)",
};
