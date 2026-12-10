import type { TeamMember } from "@matrix-os/contracts";
import { Folder, MessageSquare, Terminal } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "../Button.js";
import type { CollaborationDirectApi, CollaborationOrganizationShare, CollaborationOrganizationShareLocator } from "../collaboration/direct-api.js";
import { subscribeCollaborationDiscoveryChanged } from "../collaboration/discovery-events.js";
import "./team-shared-with-me.css";

export type TeamShareDirectory = Pick<CollaborationDirectApi, "getOrganizationShared">;
type DiscoveryPage = Awaited<ReturnType<TeamShareDirectory["getOrganizationShared"]>>;
export type TeamSharedLocator = Omit<CollaborationOrganizationShareLocator, "organizationId">;

interface SharedRow {
  locator: TeamSharedLocator;
  title: string;
  detail: "Viewer" | "Editor" | "Owner" | "Offline";
}

const kinds = {
  chat: { title: "Shared chat", icon: MessageSquare },
  folder: { title: "Shared folder", icon: Folder },
  project: { title: "Shared project", icon: Folder },
  terminal: { title: "Shared terminal", icon: Terminal },
};
const roles = { viewer: "Viewer", editor: "Editor", owner: "Owner" } as const;

function groupShares(items: CollaborationOrganizationShare[], organizationId: string) {
  // The direct API validates and bounds each directory page before this render projection.
  const groups = new Map<string, { ownerId: string; rows: SharedRow[] }>();
  for (const item of items) {
    const { scopeId, runtimeId, ownerId, kind, authorityGeneration } = item;
    if (item.organizationId !== organizationId) continue;
    const groupId = JSON.stringify([ownerId, runtimeId]);
    const group = groups.get(groupId) ?? { ownerId, rows: [] };
    group.rows.push({
      locator: { scopeId, runtimeId, ownerId, kind, authorityGeneration },
      title: item.state === "available" && item.title ? item.title : kinds[kind].title,
      detail: item.state === "available" ? roles[item.role] : "Offline",
    });
    groups.set(groupId, group);
  }
  return groups;
}

export function TeamSharedWithMe({ directory, organizationId, members, onOpen }: {
  directory: TeamShareDirectory;
  organizationId: string;
  members: readonly TeamMember[];
  onOpen(locator: TeamSharedLocator): void;
}) {
  const [cursor, setCursor] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{
    directory: TeamShareDirectory;
    organizationId: string;
    cursor: string | undefined;
    refresh: number;
    page: { groups: ReturnType<typeof groupShares>; nextCursor?: string } | null;
  }>();
  const reload = useCallback(() => {
    setCursor(undefined);
    setRefresh((current) => current + 1);
  }, []);

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- use the renderer-owned direct session and drop results from replaced directory requests.
  useEffect(() => {
    let active = true;
    const publish = (page: DiscoveryPage | null) => {
      if (!active) return;
      setResult({ directory, organizationId, cursor, refresh, page: page ? {
        groups: groupShares(page.items, organizationId), ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      } : null });
    };
    void directory.getOrganizationShared(organizationId, cursor).then(publish).catch((error: unknown) => {
      console.warn("[team] shared directory unavailable", error instanceof Error ? error.name : "UnknownError");
      publish(null);
    });
    return () => { active = false; };
  }, [cursor, directory, organizationId, refresh]);

  useEffect(() => {
    const unsubscribe = subscribeCollaborationDiscoveryChanged(reload);
    window.addEventListener("focus", reload);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", reload);
    };
  }, [reload]);

  const current = result?.directory === directory && result.organizationId === organizationId
    && result.cursor === cursor && result.refresh === refresh ? result.page : undefined;
  return (
    <section aria-label="Shared with me" className="ph-no-capture team-shared-with-me">
      <h3>Shared with me</h3>
      {current === undefined ? <p role="status">Loading shared items…</p> : null}
      {current === null ? (
        <div role="alert">
          <p>Couldn't load shared items.</p>
          <Button tone="studio" variant="ghost" size="sm" onClick={reload}>Retry</Button>
        </div>
      ) : null}
      {current && current.groups.size === 0 && !current.nextCursor ? <p>No shared items.</p> : null}
      {current && Array.from(current.groups, ([id, group]) => (
        <div key={id}>
          <h4>{members.find((member) => member.actorId === group.ownerId)?.displayName ?? "Teammate"} · Shared computer</h4>
          <ul>
            {group.rows.map(({ locator, title, detail }) => {
              const Icon = kinds[locator.kind].icon;
              return <li key={locator.scopeId}>
                <Button tone="studio" variant="ghost" size="sm" className="team-shared-row"
                  onClick={detail === "Offline" ? reload : () => onOpen(locator)}
                  aria-label={detail === "Offline" ? `Retry ${title}` : `${title}, ${detail}`}>
                  <Icon aria-hidden size={14} />
                  <span>{title}</span>
                  <small>{detail}</small>
                </Button>
              </li>;
            })}
          </ul>
        </div>
      ))}
      {current && cursor !== undefined ? <Button tone="studio" variant="ghost" size="sm" onClick={reload}>First page</Button> : null}
      {current?.nextCursor && current.nextCursor !== cursor ? (
        <Button tone="studio" variant="ghost" size="sm" onClick={() => setCursor(current.nextCursor)}>More shared items</Button>
      ) : null}
    </section>
  );
}
