/** Google's documented Antigravity CLI installer; no npm package exists. */
export const ANTIGRAVITY_INSTALLER_URL = "https://antigravity.google/cli/install.sh";

/**
 * POSIX sh: fails when the download or the installer fails, and always removes
 * the script. Installs into `$MATRIX_NODE_PREFIX/bin`, which callers export.
 * Shared by the Terminal "+" Install action and the Settings install workflow.
 */
export function officialInstallerCommand(url: string): string {
  return `installer="$(mktemp)" && { curl -fsSL --connect-timeout 10 --max-time 120 -o "$installer" ${url} `
    + `&& bash "$installer" --dir "$MATRIX_NODE_PREFIX/bin"; status=$?; rm -f "$installer"; [ "$status" -eq 0 ]; }`;
}
