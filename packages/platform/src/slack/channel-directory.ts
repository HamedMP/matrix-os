/**
 * Spec 2795 resource limits: Slack channel names are cached in memory only (never stored),
 * 1,000 channels per workspace and 200 workspaces, LRU, 15 minute TTL.
 */
export const CHANNEL_NAMES_PER_WORKSPACE = 1_000;
export const CHANNEL_NAME_WORKSPACES = 200;
export const CHANNEL_NAME_TTL_MS = 15 * 60_000;

export class SlackChannelNameCache {
  private readonly workspaces = new Map<string, Map<string, { name: string; at: number }>>();
  constructor(private readonly now: () => number = Date.now) {}

  remember(workspace: string, channelId: string, name: string): void {
    let names = this.workspaces.get(workspace);
    if (names) this.workspaces.delete(workspace);
    else {
      names = new Map();
      while (this.workspaces.size >= CHANNEL_NAME_WORKSPACES) { const oldest = this.workspaces.keys().next().value; if (oldest === undefined) break; this.workspaces.delete(oldest); }
    }
    this.workspaces.set(workspace, names);
    names.delete(channelId);
    while (names.size >= CHANNEL_NAMES_PER_WORKSPACE) { const oldest = names.keys().next().value; if (oldest === undefined) break; names.delete(oldest); }
    names.set(channelId, { name, at: this.now() });
  }

  name(workspace: string, channelId: string): string | null {
    const entry = this.workspaces.get(workspace)?.get(channelId);
    if (!entry) return null;
    if (this.now() - entry.at >= CHANNEL_NAME_TTL_MS) { this.workspaces.get(workspace)?.delete(channelId); return null; }
    return entry.name;
  }

  forget(workspace: string): void { this.workspaces.delete(workspace); }
  get size(): number { let total = 0; for (const names of this.workspaces.values()) total += names.size; return total; }
}
