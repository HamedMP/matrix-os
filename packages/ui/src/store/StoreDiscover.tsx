import { BriefcaseBusiness, Code2, Gamepad2, GraduationCap, HeartPulse, House, TrendingUp, Wallet } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import {
  STORE_CATEGORIES,
  deriveStoreIntegrationStates,
  storeErrorCopy,
  storeMadeForYou,
  type StoreCategoryId,
  type StoreHome,
  type StoreHomeSection,
  type StoreListingView,
} from "@matrix-os/contracts/store";
import { StoreAppRow, StoreAppTile, StoreIntegrationChip, StoreMeta, StoreAppIcon, type StoreActionProps } from "./StoreParts.js";
import type { StoreInventory } from "./use-store-data.js";
import { Button } from "../Button.js";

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

export interface StoreDiscoverProps {
  home: StoreHome & { offline?: boolean };
  onRetry?(): void;
  inventory: StoreInventory | undefined;
  iconUrl(listing: StoreListingView): string;
  onSelect(listing: StoreListingView): void;
  onCategory(category: StoreCategoryId): void;
  onGet: StoreActionProps["onGet"];
  onOpen: StoreActionProps["onOpen"];
}

/** "Gmail", "Gmail and GitHub", "Gmail, Calendar, and GitHub" (the Figma copy pass uses the serial comma). */
function joinNames(names: readonly string[]): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}

function Featured({ listing, inventory, iconUrl, onSelect, onGet, onOpen }: Omit<StoreDiscoverProps, "home" | "onCategory" | "onRetry"> & { listing: StoreListingView }) {
  const states = deriveStoreIntegrationStates(listing.worksWith, inventory ?? null);
  return (
    <section className="mxs-hero" aria-labelledby="mxs-hero-title" data-accent={listing.accent}>
      <div className="mxs-hero__text">
        <p className="mxs-hero__eyebrow"><span className="mxs-badge">Featured</span>{listing.firstParty ? <span className="mxs-hero__by">Made by Matrix</span> : null}</p>
        <h2 id="mxs-hero-title" className="mxs-hero__title">{listing.name}</h2>
        <p className="mxs-hero__description">{listing.description}</p>
        {listing.worksWith.length > 0 ? (
          <p className="mxs-hero__works">
            <span className="mxs-muted">Works with</span>
            {listing.worksWith.map((service, index) => <StoreIntegrationChip key={service.id} service={service} state={states[index]?.state ?? "unknown"} />)}
          </p>
        ) : null}
        <p className="mxs-hero__actions">
          {listing.installed
            ? <Button variant="primary" size="sm" onClick={() => onOpen(listing)}>Open</Button>
            : <Button variant="primary" size="sm" onClick={() => onGet(listing)}>Get</Button>}
          <Button variant="ghost" size="sm" onClick={() => onSelect(listing)}>See details</Button>
          <StoreMeta listing={listing} />
        </p>
      </div>
      <div className="mxs-hero__art"><StoreAppIcon src={iconUrl(listing)} name={listing.name} size={120} /></div>
    </section>
  );
}

function SectionError() {
  return <p className="mxs-inline-error" role="status">{storeErrorCopy("unavailable")} This section will be back soon.</p>;
}

function RowSection({ title, section, props }: { title: string; section: StoreHomeSection; props: StoreDiscoverProps }) {
  if (section.status === "hidden") return null;
  return (
    <section className="mxs-column" aria-label={title}>
      <h2 className="mxs-section-title">{title}</h2>
      {section.status === "error" ? <SectionError /> : section.items.length === 0 ? <p className="mxs-muted">Nothing here yet.</p> : (
        <ul className="mxs-rows">
          {section.items.slice(0, 4).map(listing => (
            <StoreAppRow key={listing.id} listing={listing} iconUrl={props.iconUrl(listing)} onSelect={props.onSelect} onGet={props.onGet} onOpen={props.onOpen} />
          ))}
        </ul>
      )}
    </section>
  );
}

export function StoreDiscover(props: StoreDiscoverProps) {
  const { home, inventory } = props;
  const madeForYou = useMemo(() => inventory === undefined ? null : storeMadeForYou(home.forYouCandidates, inventory, 4), [home.forYouCandidates, inventory]);
  const usedNames = useMemo(() => {
    if (!inventory) return [];
    const active = new Set(inventory.filter(c => c.status === "active").map(c => c.service));
    const names = new Map<string, string>();
    for (const listing of madeForYou ?? []) for (const s of listing.worksWith) if (active.has(s.id)) names.set(s.id, s.name);
    return [...names.values()];
  }, [inventory, madeForYou]);

  return (
    <div className="mxs-discover">
      {home.offline ? (
        <div className="mxs-banner" role="status">
          <span>You’re offline · Cached from {new Date(home.asOf).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} · installs require connection. Your apps work offline.</span>
          {props.onRetry ? <Button variant="secondary" size="sm" onClick={props.onRetry}>Try again</Button> : null}
        </div>
      ) : home.stale ? <p className="mxs-stale" role="status">Showing the Store from {new Date(home.asOf).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. Some sections may be out of date.</p> : null}
      {home.featured ? <Featured listing={home.featured} {...props} /> : null}

      <section aria-labelledby="mxs-categories">
        <h2 id="mxs-categories" className="mxs-section-title">Categories</h2>
        <ul className="mxs-categories">
          {STORE_CATEGORIES.map(category => (
            <li key={category.id}>
              <button type="button" className="mxs-category" onClick={() => props.onCategory(category.id)}>
                <span className="mxs-category__icon" aria-hidden="true">{CATEGORY_ICONS[category.id]}</span>
                {category.label}
              </button>
            </li>
          ))}
        </ul>
      </section>

      {/* R-BR-2: hidden, not empty, when the inventory is unknown or nothing is ready. */}
      {madeForYou && madeForYou.length > 0 ? (
        <section aria-labelledby="mxs-for-you">
          <h2 id="mxs-for-you" className="mxs-section-title">Made for you</h2>
          {usedNames.length > 0 ? <p className="mxs-section-subtitle">Ready with {joinNames(usedNames)}</p> : null}
          <div className="mxs-tiles">
            {madeForYou.map(listing => (
              <StoreAppTile key={listing.id} listing={listing} iconUrl={props.iconUrl(listing)} onSelect={props.onSelect} onGet={props.onGet} onOpen={props.onOpen} />
            ))}
          </div>
        </section>
      ) : null}

      <div className="mxs-columns">
        <RowSection title="Top apps" section={home.sections.topApps} props={props} />
        <RowSection title="New this week" section={home.sections.newThisWeek} props={props} />
        <RowSection title="Made by Matrix" section={home.sections.madeByMatrix} props={props} />
      </div>
    </div>
  );
}
