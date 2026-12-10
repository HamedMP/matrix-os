import { BriefcaseBusiness, Code2, Gamepad2, GraduationCap, HeartPulse, House, TrendingUp, Wallet } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import {
  STORE_CATEGORIES,
  deriveStoreIntegrationStates,
  storeErrorCopy,
  storeMadeForYou,
  type StoreCategoryId,
  type StoreHome,
  type StoreHomeSection,
  type StoreInstallSource,
  type StoreListingView,
} from "@matrix-os/contracts/store";
import { StoreAppRow, StoreAppTile, StoreButton, StoreIntegrationChip, StoreMatrixAvatar, StoreMeta, StoreAppIcon, StoreNeedsMatrix, type StoreActionProps } from "./StoreParts.js";
import type { StoreInventory } from "./use-store-data.js";

const CATEGORY_ICONS: Record<StoreCategoryId, ReactNode> = {
  work: <BriefcaseBusiness size={26} />,
  money: <Wallet size={26} />,
  sales: <TrendingUp size={26} />,
  engineering: <Code2 size={26} />,
  "home-life": <House size={26} />,
  health: <HeartPulse size={26} />,
  learning: <GraduationCap size={26} />,
  games: <Gamepad2 size={26} />,
};

/** Figma 79.1 category tiles use the sculpted gallery art, one app per category. */
const CATEGORY_ART: Record<StoreCategoryId, string> = {
  work: "gallery-projects",
  money: "gallery-cashflow",
  sales: "gallery-pipeline",
  engineering: "gallery-releases",
  "home-life": "gallery-meal-planner",
  health: "gallery-workout-coach",
  learning: "gallery-study-notes",
  games: "gallery-chess-coach",
};

/** Figma 79.3 category head: one short line under the category name. */
export const CATEGORY_BLURB: Record<StoreCategoryId, string> = {
  work: "Notes, meetings, projects and follow-ups.",
  money: "Invoices, budgets, subscriptions and spend.",
  sales: "Pipeline, deals and campaigns.",
  engineering: "Releases, analytics and on-call.",
  "home-life": "Plans, trips, meals and the house.",
  health: "Workouts, habits and focus.",
  learning: "Reading, study notes and courses.",
  games: "Chess and other games.",
};

export function CategoryIcon({ category, systemIconUrl, size = 40 }: { category: StoreCategoryId; systemIconUrl?(slug: string): string; size?: number }) {
  const src = systemIconUrl?.(CATEGORY_ART[category]) ?? "";
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <span className="mxst-category__icon" aria-hidden="true">{CATEGORY_ICONS[category]}</span>;
  return <img className="mxst-category__art" src={src} alt="" width={size} height={size} style={{ width: size, height: size }} onError={() => setFailed(true)} />;
}

/** The home sections that have a "See all" page (79.1). */
export type StoreHomeSectionKey = "forYou" | "topApps" | "newThisWeek" | "madeByMatrix";
const STORE_SECTION_TITLES: Record<StoreHomeSectionKey, string> = {
  forYou: "Made for you", topApps: "Top apps", newThisWeek: "New this week", madeByMatrix: "Made by Matrix",
};
/** Discover shows this many rows per column and tiles in Made for you; See all shows the rest. */
const DISCOVER_PREVIEW = 4;
/** R-BR-2: at most 6 ready apps in Made for you. */
const MADE_FOR_YOU_MAX = 6;

export interface StoreDiscoverProps {
  home: StoreHome & { offline?: boolean };
  onRetry?(): void;
  inventory: StoreInventory | undefined;
  iconUrl(listing: StoreListingView): string;
  /** `source`: where the owner found it, when the page alone does not say (Made for you). */
  onSelect(listing: StoreListingView, source?: StoreInstallSource): void;
  onCategory(category: StoreCategoryId): void;
  /** "All categories": every app, across categories. */
  onAllCategories?(): void;
  onSeeAll?(section: StoreHomeSectionKey): void;
  /** A shipped OS icon by slug (category art). */
  systemIconUrl?(slug: string): string;
  onGet: StoreActionProps["onGet"];
  onOpen: StoreActionProps["onOpen"];
  /** The host's system update, for a release this computer is too old for. */
  onUpdateSystem?(): void;
}

function SectionHead({ id, title, action, onAction, children }: { id?: string; title: string; action: string; onAction?: () => void; children?: ReactNode }) {
  return (
    <div className="mxst-section-head">
      <div>
        <h2 id={id} className="mxst-section-title">{title}</h2>
        {children}
      </div>
      {onAction ? <StoreButton variant="ghost" size="sm" aria-label={action === "See all" ? `See all ${title}` : action} onClick={onAction}>{action}</StoreButton> : null}
    </div>
  );
}

/** Items for a section's See all page; null when the section can't be shown (hidden, failed or unknown inventory). */
function sectionItems(home: StoreHome, inventory: StoreInventory | undefined, section: StoreHomeSectionKey): StoreListingView[] | null {
  if (section === "forYou") return inventory === undefined ? null : storeMadeForYou(home.forYouCandidates, inventory, MADE_FOR_YOU_MAX);
  const value = home.sections[section];
  return value.status === "ok" ? value.items : null;
}

/** A home section's See all page: every item the home payload carries for it. */
export function StoreSectionPage({ home, inventory, section, iconUrl, onSelect, onGet, onOpen, onUpdateSystem }: {
  home: StoreHome; inventory: StoreInventory | undefined; section: StoreHomeSectionKey; iconUrl(listing: StoreListingView): string;
  onSelect(listing: StoreListingView): void;
} & Omit<StoreActionProps, "listing">) {
  const title = STORE_SECTION_TITLES[section];
  const items = sectionItems(home, inventory, section);
  return (
    <section className="mxst-section-page" aria-label={title}>
      <h2 className="mxst-page-title">{title}</h2>
      {items === null ? <SectionError /> : items.length === 0 ? <p className="mxst-muted">Nothing here yet.</p> : (
        <ul className="mxst-rows mxst-rows--grid">
          {items.map(listing => <StoreAppRow key={listing.id} listing={listing} iconUrl={iconUrl(listing)} onSelect={onSelect} onGet={onGet} onOpen={onOpen} onUpdateSystem={onUpdateSystem} />)}
        </ul>
      )}
    </section>
  );
}

/** "Gmail", "Gmail and GitHub", "Gmail, Calendar, and GitHub" (the Figma copy pass uses the serial comma). */
function joinNames(names: readonly string[]): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}

function Featured({ listing, inventory, iconUrl, onSelect, onGet, onOpen, onUpdateSystem }: Omit<StoreDiscoverProps, "home" | "onCategory" | "onRetry"> & { listing: StoreListingView }) {
  const states = deriveStoreIntegrationStates(listing.worksWith, inventory ?? null);
  return (
    <section className="mxst-hero" aria-labelledby="mxst-hero-title" data-accent={listing.accent}>
      <div className="mxst-hero__text">
        <p className="mxst-hero__eyebrow">
          <span className="mxst-badge">Featured</span>
          {listing.firstParty ? <><StoreMatrixAvatar /><span className="mxst-hero__by">Made by Matrix</span></> : null}
        </p>
        <h2 id="mxst-hero-title" className="mxst-hero__title">{listing.name}</h2>
        <p className="mxst-hero__description">{listing.description}</p>
        {listing.worksWith.length > 0 ? (
          <p className="mxst-hero__works">
            <span className="mxst-muted">Works with</span>
            {listing.worksWith.map((service, index) => <StoreIntegrationChip key={service.id} service={service} state={states[index]?.state ?? "unknown"} />)}
          </p>
        ) : null}
        <p className="mxst-hero__actions">
          {listing.installed
            ? <StoreButton variant="primary" onClick={() => onOpen(listing)}>Open</StoreButton>
            : listing.incompatible
              // Codex r6 P1-6: the same treatment as every other Get, never a dialog with directions only.
              ? <StoreNeedsMatrix incompatible={listing.incompatible} onUpdateSystem={onUpdateSystem} />
              : <StoreButton variant="primary" onClick={() => onGet(listing)}>Get</StoreButton>}
          <StoreButton variant="ghost" onClick={() => onSelect(listing)}>See details</StoreButton>
          <StoreMeta listing={listing} />
        </p>
      </div>
      <div className="mxst-hero__art"><StoreAppIcon src={iconUrl(listing)} name={listing.name} size={144} /></div>
    </section>
  );
}

function SectionError() {
  return <p className="mxst-inline-error" role="status">{storeErrorCopy("unavailable")} This section will be back soon.</p>;
}

function RowSection({ sectionKey, section, props }: { sectionKey: Exclude<StoreHomeSectionKey, "forYou">; section: StoreHomeSection; props: StoreDiscoverProps }) {
  if (section.status === "hidden") return null;
  const title = STORE_SECTION_TITLES[sectionKey];
  const seeAll = props.onSeeAll && section.status === "ok" && section.items.length > 0 ? () => props.onSeeAll?.(sectionKey) : undefined;
  return (
    <section className="mxst-column" aria-label={title}>
      <SectionHead title={title} action="See all" onAction={seeAll} />
      {section.status === "error" ? <SectionError /> : section.items.length === 0 ? <p className="mxst-muted">Nothing here yet.</p> : (
        <ul className="mxst-rows">
          {section.items.slice(0, DISCOVER_PREVIEW).map(listing => (
            <StoreAppRow key={listing.id} listing={listing} iconUrl={props.iconUrl(listing)} onSelect={props.onSelect} onGet={props.onGet} onOpen={props.onOpen} onUpdateSystem={props.onUpdateSystem} />
          ))}
        </ul>
      )}
    </section>
  );
}

export function StoreDiscover(props: StoreDiscoverProps) {
  const { home, inventory } = props;
  const madeForYou = useMemo(() => inventory === undefined ? null : storeMadeForYou(home.forYouCandidates, inventory, DISCOVER_PREVIEW), [home.forYouCandidates, inventory]);
  const usedNames = useMemo(() => {
    if (!inventory) return [];
    const active = new Set(inventory.filter(c => c.status === "active").map(c => c.service));
    const names = new Map<string, string>();
    for (const listing of madeForYou ?? []) for (const s of listing.worksWith) if (active.has(s.id)) names.set(s.id, s.name);
    return [...names.values()];
  }, [inventory, madeForYou]);

  return (
    <div className="mxst-discover">
      {home.offline ? (
        <div className="mxst-banner" role="status">
          <span>You’re offline · Cached from {new Date(home.asOf).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} · installs require connection. Your apps work offline.</span>
          {props.onRetry ? <StoreButton variant="secondary" size="sm" onClick={props.onRetry}>Try again</StoreButton> : null}
        </div>
      ) : home.stale ? <p className="mxst-stale" role="status">Showing the Store from {new Date(home.asOf).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. Some sections may be out of date.</p> : null}
      {home.featured ? <Featured listing={home.featured} {...props} /> : null}

      <section aria-labelledby="mxst-categories">
        <SectionHead id="mxst-categories" title="Categories" action="All categories" onAction={props.onAllCategories} />
        <ul className="mxst-categories">
          {STORE_CATEGORIES.map(category => (
            <li key={category.id}>
              <button type="button" className="mxst-category" onClick={() => props.onCategory(category.id)}>
                <CategoryIcon category={category.id} systemIconUrl={props.systemIconUrl} />
                {category.label}
              </button>
            </li>
          ))}
        </ul>
      </section>

      {/* R-BR-2: hidden, not empty, when the inventory is unknown or nothing is ready. */}
      {madeForYou && madeForYou.length > 0 ? (
        <section aria-labelledby="mxst-for-you">
          <SectionHead id="mxst-for-you" title="Made for you" action="See all" onAction={props.onSeeAll ? () => props.onSeeAll?.("forYou") : undefined}>
            {usedNames.length > 0 ? <p className="mxst-section-subtitle">Ready with {joinNames(usedNames)}</p> : null}
          </SectionHead>
          <div className="mxst-tiles">
            {madeForYou.map(listing => (
              <StoreAppTile key={listing.id} listing={listing} iconUrl={props.iconUrl(listing)} onSelect={item => props.onSelect(item, "made_for_you")} onGet={item => props.onGet(item, "made_for_you")} onOpen={props.onOpen} onUpdateSystem={props.onUpdateSystem} />
            ))}
          </div>
        </section>
      ) : null}

      <div className="mxst-columns">
        <RowSection sectionKey="topApps" section={home.sections.topApps} props={props} />
        <RowSection sectionKey="newThisWeek" section={home.sections.newThisWeek} props={props} />
        <RowSection sectionKey="madeByMatrix" section={home.sections.madeByMatrix} props={props} />
      </div>
    </div>
  );
}
