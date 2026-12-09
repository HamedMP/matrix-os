import { BookOpen, Eye, GitBranch, Layers, ListChecks, Mic, Settings, Sparkles, Zap } from "lucide-react";
import { DISCOVERY_VIEW_LABELS, DISCOVERY_VIEWS, type DiscoveryCounts, type DiscoveryView } from "@matrix-os/contracts/discovery";

const ICONS: Record<DiscoveryView, typeof Mic> = {
  programmes: Layers, interviews: Mic, questionnaires: ListChecks, captures: Eye, processes: GitBranch, sops: BookOpen, opportunities: Sparkles, adoption: Zap, settings: Settings,
};

/** The Team sidebar's Discovery group (R41). Counts are live; settings has none. */
export function DiscoverySidebarGroup({ title, counts, active, onSelect, rail = false }: {
  title: string;
  counts: DiscoveryCounts | null;
  /** The view on screen; null when no Discover tab is open, so no row is current. */
  active: DiscoveryView | null;
  onSelect: (view: DiscoveryView) => void;
  rail?: boolean;
}) {
  return (
    <nav className={rail ? "mdisc-nav mdisc-rail-nav" : "mdisc-nav"} aria-label="Discovery">
      <div className="mdisc-nav-title">{title}</div>
      <ul>
        {DISCOVERY_VIEWS.map((view) => {
          const Icon = ICONS[view];
          const count = view === "settings" || !counts ? null : counts[view];
          return (
            <li key={view}>
              <button type="button" className="mdisc-nav-item" aria-current={view === active ? "page" : undefined} onClick={() => onSelect(view)}>
                <Icon size={15} aria-hidden="true" />
                <span>{DISCOVERY_VIEW_LABELS[view]}</span>
                {count !== null ? <span className="mdisc-nav-count">{count}</span> : null}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
