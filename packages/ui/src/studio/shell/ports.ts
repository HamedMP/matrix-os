/** A dev server on a computer, as the status bar's Ports segment (17.3) and the Browser preview (B-14) show it. */
export interface StudioPort {
  port: number;
  label: string;
  url: string;
}

/**
 * The dev servers running on a Studio computer (17.3 Ports). Empty until the platform's `studio.ports.list`
 * exists, so the Browser preview shows its no-ports state instead of guessing a localhost port.
 */
export async function studioPortsFor(_computerId: string): Promise<readonly StudioPort[]> {
  return [];
}
