"use client";

import { useEffect, useRef, useState } from "react";
import { buildIntegrationSections, integrationDescription, type IntegrationCatalogItem } from "@matrix-os/contracts/integration-marketplace";
import { Button } from "../Button.js";
import { AlertCircle } from "lucide-react";
import { Pill } from "../studio/primitives/Pill.js";
import { Menu, type MenuEntry } from "../studio/shell/Menu.js";
import type { IntegrationRowPresentation } from "./IntegrationMarketplace.js";

const SHOWN_PER_SECTION = 5;

/**
 * Studio Settings › Connect apps (Figma 3g.4 `3048:12110`): search, connected apps, then the catalog in compact rows.
 */
export function StudioIntegrationList<T extends IntegrationCatalogItem>({
  services, connectedIds, connectingId, onConnect, rowPresentation, failedIds, lockWhileConnecting = true, addAccounts = true,
  preselectId = null, onPreselectShown, expiredIds = [], manageActions, canConnect,
}: {
  services: readonly T[];
  connectedIds: readonly string[];
  connectingId?: string | null;
  onConnect: (id: string) => void;
  rowPresentation?: (service: T) => IntegrationRowPresentation | undefined;
  failedIds?: readonly string[];
  lockWhileConnecting?: boolean;
  addAccounts?: boolean;
  preselectId?: string | null;
  onPreselectShown?: (id: string) => void;
  expiredIds?: readonly string[];
  manageActions?: (service: T) => readonly MenuEntry[];
  canConnect?: (service: T) => boolean;
}) {
  const [query, setQuery] = useState("");
  const [showAllPopular, setShowAllPopular] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const shownPreselect = useRef<string | null>(null);
  const failed = new Set(failedIds);
  const preselected = preselectId && services.some((service) => service.id === preselectId) ? preselectId : null;
  const activeQuery = query.trim();
  const categorized = buildIntegrationSections(services, { query: activeQuery, connectedIds, leading: { title: "Connected", ids: connectedIds } });
  const rest = categorized.filter((section) => section.title !== "Connected").flatMap((section) => section.services);
  const sections = [
    ...categorized.filter((section) => section.title === "Connected"),
    ...(rest.length > 0 ? [{ title: activeQuery ? "Results" : "Popular", services: rest }] : []),
  ];
  const revealPopular = rest.findIndex((service) => service.id === preselected) >= SHOWN_PER_SECTION;

  useEffect(() => {
    if (!preselected) { shownPreselect.current = null; return; }
    if (shownPreselect.current === preselected) return;
    if (activeQuery) { setQuery(""); return; }
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-preselected]") ?? [])]
      .find((element) => element.getAttribute("data-integration-id") === preselected);
    if (!row) return;
    shownPreselect.current = preselected;
    row.scrollIntoView?.({ block: "center" });
    row.querySelector<HTMLButtonElement>("button")?.focus();
    // Keep the focused row mounted after the host acknowledges the request.
    if (revealPopular) setShowAllPopular(true);
    onPreselectShown?.(preselected);
  }, [activeQuery, preselected, onPreselectShown, revealPopular]);

  const expired = services.filter((service) => expiredIds.includes(service.id) && connectedIds.includes(service.id));
  const reconnectable = expired.find((service) => canConnect?.(service) !== false);
  const bannerApp = reconnectable ?? expired[0];
  const locked = lockWhileConnecting && Boolean(connectingId);
  return (
    <div className="mx-connect" data-testid="integrations-grid" ref={listRef}>
      {bannerApp ? (
        <div className="mx-connect__banner" role="alert">
          <AlertCircle className="mx-connect__banner-icon" aria-hidden size={14} strokeWidth={2} />
          <span>{bannerApp.name} expired{expired.length > 1 ? ` (and ${expired.length - 1} more)` : ""}.
            {reconnectable ? " Reconnect to keep it working." : " Reconnection is unavailable."}</span>
          {reconnectable ? <Button tone="studio" size="sm" variant="outline" disabled={locked}
            onClick={() => onConnect(reconnectable.id)}>Reconnect</Button> : (
            <ManageIntegration name={bannerApp.name} variant="outline" actions={manageActions?.(bannerApp) ?? []} disabled={locked} />
          )}
        </div>
      ) : null}
      <input type="search" className="mx-connect__search" aria-label="Search apps" placeholder={services.length > 1 ? `Search ${services.length} apps` : "Search apps"}
        value={query} onChange={(event) => setQuery(event.target.value.slice(0, 80))} />
      {sections.map((section) => {
        const all = activeQuery !== "" || section.title === "Connected" || showAllPopular || revealPopular;
        const visible = all ? section.services : section.services.slice(0, SHOWN_PER_SECTION);
        return (
          <section key={section.title} aria-label={section.title} className="mx-connect__section">
            <header className="mx-connect__head">
              <h3>{section.title}</h3>
              {!all && section.services.length > SHOWN_PER_SECTION ? (
                <button type="button" className="mx-connect__more" aria-label={`View all ${section.title} apps`}
                  onClick={() => setShowAllPopular(true)}>View all {section.services.length}</button>
              ) : null}
            </header>
            <div className="mx-settings-card mx-connect__card">
              {visible.map((service) => {
                const connected = connectedIds.includes(service.id);
                const lapsed = connected && expiredIds.includes(service.id);
                const presentation = rowPresentation?.(service);
                const connecting = connectingId === service.id;
                const connectAvailable = canConnect?.(service) !== false;
                const action = lapsed ? (connectAvailable ? { label: `Reconnect ${service.name}`, text: connecting ? "Connecting…" : "Reconnect", disabled: locked, onClick: () => onConnect(service.id) } : undefined)
                  : presentation ? presentation.action : connected && !addAccounts ? undefined : {
                  label: connected ? `Add another ${service.name} account` : failed.has(service.id) ? `Try connecting ${service.name} again` : `Connect ${service.name}`,
                  text: connecting ? "Connecting…" : connected ? "Add account" : failed.has(service.id) ? "Try again" : "Connect",
                  disabled: locked || !connectAvailable,
                  onClick: () => onConnect(service.id),
                };
                const addViaMenu = action && connected && !lapsed && !presentation ? action : undefined;
                const accountActions = manageActions?.(service) ?? [];
                const management = addViaMenu
                  ? [{ id: "add", label: "Add another account", disabled: addViaMenu.disabled, onSelect: addViaMenu.onClick }, ...accountActions]
                  : accountActions;
                const detail = lapsed ? (connectAvailable ? "Access expired. Reconnect to keep it working." : "Access expired. Reconnection is unavailable.")
                  : failed.has(service.id) ? "Sign-in didn't finish" : presentation?.detail ?? integrationDescription(service);
                return (
                  <div key={service.id} className="mx-connect__row" data-integration-id={service.id} data-testid={`integration-card-${service.id}`} data-expired={lapsed ? "" : undefined}
                    data-preselected={service.id === preselected ? "true" : undefined}>
                    <AppMark name={service.name} logoUrl={service.logoUrl} />
                    <div className="mx-connect__text">
                      <strong>{service.name}</strong>
                      <small title={detail} role={presentation?.detailIsError ? "alert" : undefined} data-error={presentation?.detailIsError ? "" : undefined}>
                        {detail}
                      </small>
                    </div>
                    <div className="mx-connect__actions">
                      {lapsed ? <Pill tone="failed">{connectAvailable ? "Reconnect needed" : "Reconnect unavailable"}</Pill>
                        : connected || presentation?.ready ? <Pill tone="done">{presentation?.ready ? "Ready" : "Connected"}</Pill> : null}
                      {presentation?.accountAction ? (
                        <Button tone="studio" size="sm" variant="ghost" aria-label={presentation.accountAction.label}
                          disabled={presentation.accountAction.disabled} onClick={presentation.accountAction.onClick}>{presentation.accountAction.text}</Button>
                      ) : null}
                      <ManageIntegration name={service.name} actions={management} disabled={locked} />
                      {action && !addViaMenu ? (
                        <Button tone="studio" size="sm" variant={lapsed ? "primary" : connected ? "ghost" : "outline"} aria-label={action.label}
                          disabled={action.disabled} onClick={action.onClick}>{action.text}</Button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
      {sections.length === 0 ? (
        <p className="mx-connect__none" role="status">{services.length === 0 ? "No apps available. Refresh to try again." : `No apps match “${query.trim()}”.`}</p>
      ) : null}
    </div>
  );
}

function ManageIntegration({ name, actions, disabled, variant = "ghost" }: {
  name: string; actions: readonly MenuEntry[]; disabled: boolean; variant?: "ghost" | "outline";
}) {
  if (actions.length === 0) return null;
  const label = `Manage ${name}`;
  return (
    <Menu label={label} align="end" trigger={<Button tone="studio" size="sm" variant={variant} aria-label={label} disabled={disabled}>Manage</Button>}
      sections={[{ id: "manage", items: actions }]} />
  );
}

function AppMark({ name, logoUrl }: { name: string; logoUrl?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="mx-connect__mark" aria-hidden="true">
      {logoUrl && !failed ? <img key={logoUrl} src={logoUrl} alt="" width={18} height={18} referrerPolicy="no-referrer" onError={() => setFailed(true)} />
        : name.charAt(0)}
    </span>
  );
}
