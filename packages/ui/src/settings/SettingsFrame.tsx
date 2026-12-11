import { useCallback, useState, useSyncExternalStore, type ReactNode } from "react";
import { X } from "lucide-react";
import {
  settingsPages,
  visibleSettingsPages,
  type SettingsHostContext,
  type SettingsPage,
  type SettingsRegistry,
} from "./registry.js";
import { resolveSettingsDeepLink, resolveSettingsSectionId } from "./section-redirects.js";
import { SettingsNav } from "./SettingsNav.js";
import { SettingsPageView } from "./SettingsPageView.js";
import { SettingsSubpageContext, type SettingsSubpage } from "./subpage.js";

interface RegistryProps {
  flagOn?: (flag: string) => boolean;
  registry?: SettingsRegistry;
}

/** Registered pages whose flag is on, in nav order; re-renders when owners register. */
export function useVisibleSettingsPages({ flagOn, registry = settingsPages }: RegistryProps = {}): SettingsPage[] {
  const all = useSyncExternalStore(registry.subscribe, registry.list, registry.list);
  return visibleSettingsPages(all, flagOn);
}

/** The page an id lands on: redirects first, then the first page for an unregistered id. */
export function resolveActiveSettingsPage(pages: readonly SettingsPage[], activeId: string): SettingsPage | null {
  const wanted = resolveSettingsSectionId(activeId);
  return pages.find((page) => page.id === wanted) ?? pages[0] ?? null;
}

/** The tab a deep link named, only when the link landed on its own page (not the fallback). */
function deepLinkTab(active: SettingsPage, activeId: string): string | undefined {
  const link = resolveSettingsDeepLink(activeId);
  return link.pageId === active.id ? link.tab : undefined;
}

/** The grouped nav alone, for hosts that place their own sidebar (Electron Desktop). */
export function SettingsRegistryNav({ activeId, onNavigate, footer, studioSearch, ...registry }: RegistryProps & {
  activeId: string;
  onNavigate(id: string): void;
  footer?: ReactNode;
  studioSearch?: boolean;
}) {
  const pages = useVisibleSettingsPages(registry);
  const active = resolveActiveSettingsPage(pages, activeId);
  return <SettingsNav pages={pages} activeId={active?.id ?? null} onSelect={onNavigate} footer={footer} studioSearch={studioSearch} />;
}

/** The breadcrumb and 720 px column for the active page alone; `onClose` adds the breadcrumb's × (Studio hosts). */
export function SettingsPageArea({ activeId, context, onClose, onNavigate, ...registry }: RegistryProps & {
  activeId: string;
  context: SettingsHostContext;
  onClose?: () => void;
  /** Lets a page open another page (the host moves its nav and header). */
  onNavigate?: (pageId: string) => void;
}) {
  const pages = useVisibleSettingsPages(registry);
  const active = resolveActiveSettingsPage(pages, activeId);
  // A page's open sub-view (Figma 93.7 'Settings / Harnesses'): it names the breadcrumb, and 'Settings' leads back.
  const [subpage, setSubpage] = useState<{ pageId: string; value: SettingsSubpage } | null>(null);
  const pageId = active?.id ?? null;
  const setPageSubpage = useCallback((value: SettingsSubpage | null) => {
    setSubpage(value && pageId ? { pageId, value } : null);
  }, [pageId]);
  if (!active) {
    return (
      <div className="mx-settings-frame mx-settings-frame--empty">
        <p className="mx-settings-empty__headline">No settings yet</p>
        <p className="mx-settings-empty__description">Settings pages appear here as features are turned on.</p>
      </div>
    );
  }
  const sub = subpage?.pageId === active.id ? subpage.value : null;
  return (
    <div className="mx-settings-main">
      <header className="mx-settings-breadcrumb">
        {sub ? (
          <button type="button" className="mx-settings-breadcrumb__back" aria-label={`Back to ${active.label}`} onClick={sub.onBack}>Settings</button>
        ) : <span>Settings</span>}
        <span aria-hidden="true"> / </span>
        <span className="mx-settings-breadcrumb__current">{sub ? sub.label : active.label}</span>
        {onClose ? (
          <button type="button" className="mx-settings-breadcrumb__close" aria-label="Close Settings" onClick={onClose}>
            <X aria-hidden="true" strokeWidth={1.75} />
          </button>
        ) : null}
      </header>
      <div className="mx-settings-scroll">
        <div className="mx-settings-column">
          <SettingsSubpageContext.Provider value={setPageSubpage}>
            <SettingsPageView key={active.id} page={active} context={context} tab={deepLinkTab(active, activeId)}
              onNavigate={onNavigate} onReturnToApp={onClose} />
          </SettingsSubpageContext.Provider>
        </div>
      </div>
    </div>
  );
}

export interface SettingsFrameProps extends RegistryProps {
  /** The requested page; old ids redirect, and an unregistered id falls back to the first page. */
  activeId: string;
  onNavigate(id: string): void;
  /** Passed to every page (host callbacks, open state). */
  context: SettingsHostContext;
  /** Shown at the bottom of the nav (the Web account menu). */
  navFooter?: ReactNode;
}

/**
 * The one Settings frame for Web Canvas, Web Desktop and Web Mobile (spec
 * 2792 LC-11; Figma 3g.1 3048:9886): grouped nav, a breadcrumb and a 720 px
 * column. Electron Desktop places SettingsRegistryNav in its own sidebar and
 * SettingsPageArea in the pane, so both surfaces list the same pages.
 */
export function SettingsFrame({ activeId, onNavigate, context, navFooter, ...registry }: SettingsFrameProps) {
  const pages = useVisibleSettingsPages(registry);
  if (pages.length === 0) return <SettingsPageArea activeId={activeId} context={context} onNavigate={onNavigate} {...registry} />;
  return (
    <div className="mx-settings-frame">
      <SettingsRegistryNav activeId={activeId} onNavigate={onNavigate} footer={navFooter} {...registry} />
      <SettingsPageArea activeId={activeId} context={context} onNavigate={onNavigate} {...registry} />
    </div>
  );
}
