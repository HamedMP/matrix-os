"use client";

import { useId } from "react";
import { LayoutGrid } from "lucide-react";
import { WIN11_VIEW_ID, XP_CLASSIC_VIEW_ID, type ViewId, type ViewList, type ViewSummary } from "@matrix-os/contracts/view-registry";
import { AppearanceSection } from "./AppearanceSection.js";

const TIER_LABEL: Record<string, string> = { first_party: "View · first-party", sandboxed: "View · sandboxed" };

/** Figma 3g.13 skin thumbnails: XP Classic, Win11, and a column layout for any other view. */
function Thumbnail({ view }: { view: Pick<ViewSummary, "id"> }) {
  const kind = view.id === XP_CLASSIC_VIEW_ID ? "xp" : view.id === WIN11_VIEW_ID ? "win11" : "columns";
  return (
    <span className="mx-skin__thumb" data-kind={kind} aria-hidden>
      <span className="mx-skin__window" />
      <span className="mx-skin__bar" />
      {kind === "columns" ? <><span className="mx-skin__col" /><span className="mx-skin__col" /><span className="mx-skin__col" /></> : null}
    </span>
  );
}

export interface AppearanceSkinsProps {
  /** The cached `views.list`, or null while loading. */
  views: ViewList | null;
  currentView: ViewId;
  onSelect(view: ViewId): void;
  onManageViews(): void;
}

/**
 * Figma 3g.13 Skins: every installed view that isn't a built-in layout, as a card that switches to it; 'Manage
 * views' opens Views & plugins. The built-in layouts (Studio, Desktop, Canvas) are Layout › Default view.
 */
export function AppearanceSkins({ views, currentView, onSelect, onManageViews }: AppearanceSkinsProps) {
  const listId = useId();
  const skins = views?.items.filter((view) => view.tier !== "builtin") ?? [];
  return (
    <AppearanceSection title="Skins" detail="Full UI skins built on Matrix API."
      action={<button type="button" className="mx-appearance__link" onClick={onManageViews}><LayoutGrid aria-hidden size={13} />Manage views</button>}>
      {views === null ? <p role="status" className="mx-appearance__note">Loading skins…</p>
        : skins.length === 0 ? <p className="mx-appearance__note">No skins installed yet.</p>
        : (
          <div className="mx-skins" id={listId}>
            {skins.map((view) => (
              <button key={view.id} type="button" className="mx-skin" aria-label={`Use ${view.title}`}
                aria-pressed={view.id === currentView} onClick={() => onSelect(view.id)}>
                <Thumbnail view={view} />
                <strong>{view.title}</strong>
                {TIER_LABEL[view.tier] ? <span className="mx-skin__tier" data-tier={view.tier}>{TIER_LABEL[view.tier]}</span> : null}
                <small>{view.description}</small>
              </button>
            ))}
          </div>
        )}
    </AppearanceSection>
  );
}
