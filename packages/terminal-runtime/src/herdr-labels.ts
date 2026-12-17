// How Matrix names its herdr-core terminals (spec 2772 E6, plan "Herdr labels").
// Only terminals carrying `matrix.owner=matrix` are Matrix tabs; the owner's own
// Herdr terminals are never listed, killed or migrated.

export const HERDR_LABEL = {
  owner: "matrix.owner",
  workspace: "matrix.workspace",
  tab: "matrix.tab",
  parent: "matrix.parent",
  lifetime: "matrix.lifetime",
  theme: "matrix.theme",
} as const;
export const MATRIX_OWNER_VALUE = "matrix";

/** Herdr workspaces carry their engine in the session name, so routing needs no lookup. */
export const HERDR_SESSION_NAME = /^matrix-h-[0-9a-f]{32}$/;
export const ZELLIJ_SESSION_NAME = /^matrix-w-[0-9a-f]{32}$/;
const HERDR_ADDRESS = /^t([0-9a-z]{1,10})$/;
const PANE_ID = /^terminal_([0-9]{1,16})$/;

export function isHerdrSessionName(sessionName: string): boolean {
  return HERDR_SESSION_NAME.test(sessionName);
}

/** `t7`, `t1b` → a stable number (the address read as base 36), or undefined. */
export function herdrAddressToTabId(address: string): number | undefined {
  const match = HERDR_ADDRESS.exec(address);
  if (!match) return undefined;
  const value = Number.parseInt(match[1]!, 36);
  return Number.isSafeInteger(value) && value.toString(36) === match[1] ? value : undefined;
}

export function herdrTabIdToAddress(tabId: number): string {
  if (!Number.isSafeInteger(tabId) || tabId < 0) throw new RangeError("invalid herdr tab id");
  return `t${tabId.toString(36)}`;
}

/** The store keeps Zellij's pane id form, `terminal_<n>`; for herdr, n is the address number. */
export function herdrPaneId(address: string): string | undefined {
  const tabId = herdrAddressToTabId(address);
  return tabId === undefined ? undefined : `terminal_${tabId}`;
}

export function herdrAddressFromPaneId(paneId: string): string | undefined {
  const match = PANE_ID.exec(paneId);
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) ? herdrTabIdToAddress(value) : undefined;
}

export function matrixTabLabels(sessionName: string, internalName: string): Record<string, string> {
  return {
    [HERDR_LABEL.owner]: MATRIX_OWNER_VALUE,
    [HERDR_LABEL.workspace]: sessionName,
    [HERDR_LABEL.tab]: internalName,
  };
}

/** E6: a terminal is a Matrix tab only with Matrix's owner label. */
export function isMatrixTerminal(labels: Readonly<Record<string, string>> | null | undefined): boolean {
  return labels?.[HERDR_LABEL.owner] === MATRIX_OWNER_VALUE;
}
