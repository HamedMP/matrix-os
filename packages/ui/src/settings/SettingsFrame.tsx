import { useSyncExternalStore } from "react";
import {
  settingsPages,
  visibleSettingsPages,
  type SettingsHostContext,
  type SettingsRegistry,
} from "./registry.js";
import { resolveSettingsSectionId } from "./section-redirects.js";
import { SettingsNav } from "./SettingsNav.js";
import { SettingsPageView } from "./SettingsPageView.js";

export interface SettingsFrameProps {
  /** The requested page; old ids redirect, and an unregistered id falls back to the first page. */
  activeId: string;
  onNavigate(id: string): void;
  /** Passed to every page (host callbacks, open state). */
  context: SettingsHostContext;
  flagOn?: (flag: string) => boolean;
  registry?: SettingsRegistry;
}

/**
 * The one Settings frame for Web Canvas, Web Desktop, Electron Desktop and
 * Web Mobile (spec 2792 LC-11; Figma 3g.1 3048:9886): grouped nav on the left,
 * a breadcrumb, and a 720 px column. The host owns the window chrome and
 * remembers the last section.
 */
export function SettingsFrame({ activeId, onNavigate, context, flagOn, registry = settingsPages }: SettingsFrameProps) {
  const all = useSyncExternalStore(registry.subscribe, registry.list, registry.list);
  const pages = visibleSettingsPages(all, flagOn);
  const wanted = resolveSettingsSectionId(activeId);
  const active = pages.find((page) => page.id === wanted) ?? pages[0] ?? null;

  if (!active) {
    return (
      <div className="mx-settings-frame mx-settings-frame--empty">
        <p className="mx-settings-empty__headline">No settings yet</p>
        <p className="mx-settings-empty__description">Settings pages appear here as features are turned on.</p>
      </div>
    );
  }
  return (
    <div className="mx-settings-frame">
      <SettingsNav pages={pages} activeId={active.id} onSelect={onNavigate} />
      <div className="mx-settings-main">
        <header className="mx-settings-breadcrumb">
          <span>Settings</span>
          <span aria-hidden="true"> / </span>
          <span className="mx-settings-breadcrumb__current">{active.label}</span>
        </header>
        <div className="mx-settings-column">
          <SettingsPageView key={active.id} page={active} context={context} />
        </div>
      </div>
    </div>
  );
}
