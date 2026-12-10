/** `matrix --version` output to a version string ("0.3.23"), or null when it doesn't look like one. */
export function parseCliVersion(stdout: string): string | null {
  const match = /(?:^|[\s@v])(\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,32})?)(?:\s|$)/.exec(stdout.trim().slice(0, 200));
  return match ? match[1]! : null;
}

export const STUDIO_CLI_VERSION_CHANNEL = "studio:cli-version";
