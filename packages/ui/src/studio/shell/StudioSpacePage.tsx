import { createContext, useContext, useRef, type ReactNode } from "react";
import { Layers } from "lucide-react";
import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import { studioScopeToken, type StudioScopeItemRow, type StudioSidebarOwnerSpace } from "../model/sidebar-v1.js";
import { registerTabSurface, type TabSurfaceProps } from "../registry/registries.js";
import { studioHost } from "../registry/studio-host.js";
import { Status } from "../primitives/Status.js";
import { EmptyState } from "./EmptyState.js";

export const STUDIO_SPACE_PAGE_PATH = "__space__";

export function isStudioSpacePageRef(ref: StudioTabRef | null | undefined): boolean {
  return ref?.kind === "builtin" && ref.path === STUDIO_SPACE_PAGE_PATH;
}

export interface StudioScopePageHost {
  spaces: readonly StudioSidebarOwnerSpace[];
  status: "signed-out" | "loading" | "ready" | "unavailable";
  onOpen(row: StudioScopeItemRow, spaceId: string): void;
  canOpenRow?(row: StudioScopeItemRow, spaceId: string): boolean;
  retryMembers?(): void;
  renderRowActions?(row: StudioScopeItemRow): ReactNode;
}

export const StudioScopePageContext = createContext<StudioScopePageHost | null>(null);

export function scopePageToken(ref: StudioTabRef, path: string, key: string): string | null {
  if (ref.kind !== "builtin" || ref.path !== path) return null;
  return ref.params?.[key] ?? null;
}

export function openStudioSpacePage({ spaceId, title }: { spaceId: string; title: string }): void {
  studioHost.host.openTab({ kind: "builtin", computerId: "local", path: STUDIO_SPACE_PAGE_PATH, params: { space: studioScopeToken(spaceId) } }, { title });
}

function StudioSpacePage({ tabRef }: TabSurfaceProps) {
  const host = useContext(StudioScopePageContext);
  const itemsHeading = useRef<HTMLHeadingElement>(null);
  const token = scopePageToken(tabRef, STUDIO_SPACE_PAGE_PATH, "space");
  if (host?.status === "loading") return <p className="st-owner-space-page" role="status">Loading space</p>;
  if (!host || host.status !== "ready") return <p className="st-owner-space-page" role="status">Space unavailable</p>;
  const space = host.spaces.find(({ id }) => studioScopeToken(id) === token);
  if (!space) return <EmptyState icon={Layers} title="This space is gone" description="Close this tab or choose a space from the sidebar." />;
  return (
    <section className="st-owner-space-page ph-no-capture">
      <h1>{space.label}</h1>
      <h2 ref={itemsHeading} tabIndex={-1}>Items</h2>
      {space.membersStatus === "pending" ? <p role="status">Loading space items</p> :
        space.membersStatus === "unavailable" ? <>
          <p role="status">Space items unavailable</p>
          {host.retryMembers ? <Button tone="studio" variant="outline" size="sm" onClick={(event) => {
            if (document.activeElement === event.currentTarget) itemsHeading.current?.focus();
            host.retryMembers?.();
          }}>Retry space items</Button> : null}
        </> :
        space.rows.length === 0 ? <p>Nothing live in this space.</p> : (
        <ul className="st-owner-space-list" aria-label={`Items in ${space.label}`}>
          {space.rows.map((row) => {
            const item = row.type === "chat" ? row.chat : row.session;
            const open = host.canOpenRow?.(row, space.id) === false ? undefined : () => host.onOpen(row, space.id);
            return (
              <li key={row.key} className="st-row">
                <Status status={item.status} />
                {open ? <button type="button" className="st-row-label" onClick={open}>{item.title}</button> : <span className="st-row-label">{item.title}</span>}
                {open ? <Button tone="studio" variant="outline" size="sm" aria-label={`Open ${item.title}`} onClick={open}>Open</Button> : null}
                {host.renderRowActions?.(row)}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Registered by the host that supplies the owner Space context. */
export function registerStudioSpacePage() {
  return registerTabSurface({ id: "space", kind: "builtin", path: STUDIO_SPACE_PAGE_PATH, title: "Space", icon: Layers, component: StudioSpacePage });
}
