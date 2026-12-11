import { restoreWorkspace } from "@/platform/workspace";
import { EMPTY_SPACES, parseSpacesDoc } from "./spaces";

const MAX_SAVED_LENGTH = 256 * 1024;
const MAX_EXPORT_BYTES = 1024 * 1024;

function readDocument(storage: Pick<Storage, "getItem">, key: string): unknown {
  try {
    const value = storage.getItem(key);
    if (value === null) return undefined;
    return value.length <= MAX_SAVED_LENGTH ? JSON.parse(value) : null;
  } catch (error: unknown) {
    console.warn("[studio-spaces] saved document unavailable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

/** Export the Space records and their pin references without modifying either saved document. */
export function createStudioSpacesExport(storage: Pick<Storage, "getItem">): string | null {
  const savedSpaces = readDocument(storage, "studio-next:sidebar.spaces.v1");
  const spaces = parseSpacesDoc(savedSpaces);
  if (savedSpaces !== undefined && spaces === EMPTY_SPACES) return null;
  const workspace = restoreWorkspace(readDocument(storage, "studio-next:workspace.v1"));
  const tabs = (workspace.tabs ?? []).flatMap(({ kind, params }) => {
    const { scope, scopeId, pinned } = params;
    return kind === "studio-scope" && scope === "space" && pinned === true && typeof scopeId === "string" && /^[\w|:.-]{1,200}$/.test(scopeId)
      ? [{ kind, params: { scope, scopeId, pinned } }] : [];
  });
  if (!spaces.spaces.length && !Object.keys(spaces.colors).length && !Object.keys(spaces.names).length && !tabs.length) return null;
  const contents = JSON.stringify({ format: "matrix-studio-next-spaces", version: 1, spaces, workspace: { tabs } });
  return new TextEncoder().encode(contents).byteLength <= MAX_EXPORT_BYTES ? contents : null;
}

export function downloadStudioSpacesExport(): boolean {
  const contents = createStudioSpacesExport(window.localStorage);
  if (!contents) return false;
  const url = URL.createObjectURL(new Blob([contents], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "studio-next-spaces.json";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
