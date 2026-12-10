import { useCallback, useEffect, useState } from "react";
import type { ShareLinkDefaults } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { Switch } from "../studio/primitives/Switch.js";
import { useRegistry } from "../studio/registry/create-registry.js";
import { visibleEntries } from "../studio/registry/registries.js";
import { shareLinkSources, type ShareLinkSource } from "../share/share-link-sources.js";
import { deriveSharedLinks, type SourceResult } from "../share/shared-links-model.js";
import type { TeamClient } from "./team-client.js";

/** Frame 18.14 Settings › Shared links (3088:36915), spec 2789 R-27. */

const muted = { color: "var(--matrix-muted-fg)", fontSize: 13, margin: 0 } as const;
const box = { border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)" } as const;
const EXPIRY_LABEL: Record<ShareLinkDefaults["expiry"], string> = { "1h": "1 hour", "24h": "24 hours", "7d": "7 days", "30d": "30 days", never: "Never" };

function useSourceResults(sources: readonly ShareLinkSource[], reloadKey: number): SourceResult[] | null {
  const [results, setResults] = useState<SourceResult[] | null>(null);
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- the sources are client registries over platform and gateway reads; each run aborts the previous one.
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    void Promise.all(sources.map(async (source): Promise<SourceResult> => {
      try {
        const page = await source.list({ signal: controller.signal });
        return { sourceId: source.id, label: source.label, status: "ok", links: page.links, hasMore: Boolean(page.nextCursor) };
      } catch (error: unknown) {
        if (!controller.signal.aborted) console.warn("[share] link source unavailable", error instanceof Error ? error.name : "UnknownError");
        return { sourceId: source.id, label: source.label, status: "unavailable" };
      }
    })).then((next) => { if (active) setResults(next); });
    return () => {
      active = false;
      controller.abort();
    };
  }, [sources, reloadKey]);
  return results;
}

function DefaultsSection({ client }: { client: TeamClient }) {
  const [defaults, setDefaults] = useState<ShareLinkDefaults | null>(null);
  const [error, setError] = useState<string | null>(null);
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- per-user platform setting read once per mount.
  useEffect(() => {
    let active = true;
    client.sharing.defaults.get().then((value) => { if (active) setDefaults(value); }, (failure: unknown) => {
      console.warn("[share] link defaults unavailable", failure instanceof Error ? failure.name : "UnknownError");
      if (active) setError("Couldn't load defaults");
    });
    return () => { active = false; };
  }, [client]);
  if (!defaults) return error ? <p role="alert" style={muted}>{error}</p> : null;
  const save = (next: ShareLinkDefaults) => {
    setDefaults(next);
    setError(null);
    client.sharing.defaults.update(next).then(setDefaults, (failure: unknown) => {
      console.warn("[share] link defaults not saved", failure instanceof Error ? failure.name : "UnknownError");
      // The user's choice stays visible; they can retry.
      setError("Couldn't save · Changed elsewhere? Reload to review");
    });
  };
  return (
    <section aria-labelledby="share-defaults-heading" style={{ marginTop: 24 }}>
      <h2 id="share-defaults-heading" style={{ fontSize: 15, fontWeight: 600, margin: "0 0 8px" }}>Defaults</h2>
      <div style={box}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 14px" }}>
          <span style={{ fontSize: 13 }}>New links expire after</span>
          <Select value={defaults.expiry} onValueChange={(value) => save({ ...defaults, expiry: value as ShareLinkDefaults["expiry"] })}>
            <SelectTrigger aria-label="New links expire after"><SelectValue /></SelectTrigger>
            <SelectContent>{(Object.keys(EXPIRY_LABEL) as ShareLinkDefaults["expiry"][]).map((key) => <SelectItem key={key} value={key}>{EXPIRY_LABEL[key]}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 14px", borderTop: "1px solid var(--matrix-border)" }}>
          <div><div style={{ fontSize: 13 }}>Require sign-in</div><div style={{ ...muted, fontSize: 12 }}>People must sign in to Matrix to open your links.</div></div>
          <Switch checked={defaults.requireSignIn} onCheckedChange={(next) => save({ ...defaults, requireSignIn: next })} label="Require sign-in" />
        </div>
      </div>
      {error ? <p role="alert" style={{ ...muted, marginTop: 6 }}>{error}</p> : null}
    </section>
  );
}

function ActiveLinks({ sources }: { sources: readonly ShareLinkSource[] }) {
  const [reloadKey, setReloadKey] = useState(0);
  const [revoked, setRevoked] = useState<ReadonlySet<string>>(new Set());
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const results = useSourceResults(sources, reloadKey);
  const view = results ? deriveSharedLinks(results.map((result) => result.status === "ok" ? { ...result, links: result.links.filter((link) => !revoked.has(`${result.sourceId}:${link.id}`)) } : result), Date.now()) : null;
  const revoke = useCallback((sourceId: string, id: string) => {
    const source = sources.find((entry) => entry.id === sourceId);
    if (!source || shareLinkSources.get(sourceId) !== source) return;
    setRevokeError(null);
    setRevoked((current) => new Set(current).add(`${sourceId}:${id}`));
    source.revoke(id).catch((failure: unknown) => {
      console.warn("[share] revoke failed", failure instanceof Error ? failure.name : "UnknownError");
      setRevoked((current) => { const next = new Set(current); next.delete(`${sourceId}:${id}`); return next; });
      setRevokeError("Couldn't revoke that link · Try again");
    });
  }, [sources]);

  return (
    <section aria-labelledby="share-active-heading" style={{ marginTop: 20 }}>
      <h2 id="share-active-heading" style={{ fontSize: 15, fontWeight: 600, margin: 0 }}>Active links</h2>
      {!view ? <p role="status" style={muted}>Loading…</p> : (
        <>
          <p style={{ ...muted, margin: "2px 0 10px" }}>{view.empty ? "No shared links yet" : view.header}</p>
          {view.rows.length > 0 ? (
            <table style={{ ...box, width: "100%", borderCollapse: "separate", borderSpacing: 0, fontSize: 13 }}>
              <thead><tr style={{ textAlign: "left", color: "var(--matrix-muted-fg)", fontSize: 12 }}><th style={{ padding: "8px 14px" }}>Link</th><th>Access</th><th>Expires</th><th>Views</th><th /></tr></thead>
              <tbody>
                {view.rows.map((row) => (
                  <tr key={`${row.sourceId}:${row.id}`} data-testid="shared-link-row">
                    <td style={{ padding: "8px 14px", borderTop: "1px solid var(--matrix-border)" }}><div>{row.title}</div>{row.subtitle ? <div style={{ ...muted, fontSize: 12 }}>{row.subtitle}</div> : null}</td>
                    <td style={{ borderTop: "1px solid var(--matrix-border)" }}>{row.access}</td>
                    <td style={{ borderTop: "1px solid var(--matrix-border)" }}>{row.expiresLabel}</td>
                    <td style={{ borderTop: "1px solid var(--matrix-border)" }}>{row.views === null ? "—" : row.views}</td>
                    <td style={{ borderTop: "1px solid var(--matrix-border)", textAlign: "right", paddingRight: 8 }}><Button size="sm" variant="ghost" onClick={() => revoke(row.sourceId, row.id)}>Revoke</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {view.unavailable.map((label) => (
            <div key={label} role="status" style={{ ...muted, display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
              {label}: Unavailable <Button size="sm" variant="ghost" onClick={() => setReloadKey((value) => value + 1)}>Retry</Button>
            </div>
          ))}
          {revokeError ? <p role="alert" style={{ ...muted, marginTop: 8 }}>{revokeError}</p> : null}
        </>
      )}
    </section>
  );
}

const ALL_FLAGS_ON = () => true;

export function SharedLinksSettings({ client, isFlagOn = ALL_FLAGS_ON }: { client: TeamClient; isFlagOn?: (flag: string) => boolean }) {
  const registered = useRegistry(shareLinkSources);
  const sources = visibleEntries(registered, isFlagOn);
  const [scope, setScope] = useState(() => ({ sources, version: 0 }));
  if (sources.length !== scope.sources.length || sources.some((source, index) => source !== scope.sources[index])) {
    // A replacement may reuse an ID. Remount the list before commit so rows and mutation state stay with their source instances.
    setScope({ sources, version: scope.version + 1 });
  }

  return (
    <div style={{ maxWidth: 680, margin: "0 auto", padding: 24, color: "var(--matrix-fg)", fontFamily: "var(--matrix-font-sans)" }}>
      <h1 style={{ fontSize: 18, fontWeight: 600, margin: 0 }}>Shared links</h1>
      <p style={{ ...muted, marginTop: 4 }}>Everything you shared as a link: previews, chats, terminals to watch and artifacts.</p>
      <ActiveLinks key={scope.version} sources={scope.sources} />
      <DefaultsSection client={client} />
    </div>
  );
}
