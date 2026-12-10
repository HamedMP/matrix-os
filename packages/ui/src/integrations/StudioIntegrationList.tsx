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
  const [expanded, setExpanded] = useState<string[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const shownPreselect = useRef<string | null>(null);
  const failed = new Set(failedIds);
  // Figma 3g.4: Connected first, then one Popular list (Results while searching), not category cards.
  const categorized = buildIntegrationSections(services, { query, connectedIds, leading: { title: "Connected", ids: connectedIds } });
  const rest = categorized.filter((section) => section.title !== "Connected").flatMap((section) => section.services);
  const sections = [
    ...categorized.filter((section) => section.title === "Connected"),
    ...(rest.length > 0 ? [{ title: query.trim() ? "Results" : "Popular", services: rest }] : []),
  ];
  const preselected = preselectId && services.some((service) => service.id === preselectId) ? preselectId : null;

  useEffect(() => {
    if (!preselected || shownPreselect.current === preselected) return;
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-preselected]") ?? [])]
      .find((element) => element.getAttribute("data-integration-id") === preselected);
    if (!row) return;
    shownPreselect.current = preselected;
    row.scrollIntoView?.({ block: "center" });
    row.querySelector<HTMLButtonElement>("button")?.focus();
    onPreselectShown?.(preselected);
  }, [preselected, onPreselectShown]);

  const expired = services.filter((service) => expiredIds.includes(service.id) && connectedIds.includes(service.id));
  const firstExpired = expired[0];
  const locked = lockWhileConnecting && Boolean(connectingId);
  return (
    <div className="mx-connect" data-testid="integrations-grid" ref={listRef}>
      {firstExpired ? (
        // Figma 3g.20: the first expired app leads the page until it is reconnected.
        <div className="mx-connect__banner" role="alert">
          <AlertCircle className="mx-connect__banner-icon" aria-hidden size={14} strokeWidth={2} />
          <span>{firstExpired.name} expired{expired.length > 1 ? ` (and ${expired.length - 1} more)` : ""}. Reconnect to keep it working.</span>
          <Button tone="studio" size="sm" variant="outline" disabled={locked || canConnect?.(firstExpired) === false}
            onClick={() => onConnect(firstExpired.id)}>Reconnect</Button>
        </div>
      ) : null}
      <input type="search" className="mx-connect__search" aria-label="Search apps" placeholder={services.length > 1 ? `Search ${services.length} apps` : "Search apps"}
        value={query} onChange={(event) => setQuery(event.target.value.slice(0, 80))} />
      {sections.map((section) => {
        const all = query.trim() !== "" || section.title === "Connected" || expanded.includes(section.title)
          || (preselected !== null && section.services.some((service) => service.id === preselected));
        const visible = all ? section.services : section.services.slice(0, SHOWN_PER_SECTION);
        return (
          <section key={section.title} aria-label={section.title} className="mx-connect__section">
            <header className="mx-connect__head">
              <h3>{section.title}</h3>
              {!all && section.services.length > SHOWN_PER_SECTION ? (
                <button type="button" className="mx-connect__more" aria-label={`View all ${section.title} apps`}
                  onClick={() => setExpanded((previous) => [...previous, section.title])}>View all {section.services.length}</button>
              ) : null}
            </header>
            <div className="mx-settings-card mx-connect__card">
              {visible.map((service) => {
                const connected = connectedIds.includes(service.id);
                const lapsed = connected && expiredIds.includes(service.id);
                const presentation = rowPresentation?.(service);
                const connecting = connectingId === service.id;
                const connectDisabled = locked || canConnect?.(service) === false;
                const action = lapsed ? { label: `Reconnect ${service.name}`, text: connecting ? "Connecting…" : "Reconnect", disabled: connectDisabled, onClick: () => onConnect(service.id) }
                  : presentation ? presentation.action : connected && !addAccounts ? undefined : {
                  label: connected ? `Add another ${service.name} account` : failed.has(service.id) ? `Try connecting ${service.name} again` : `Connect ${service.name}`,
                  text: connecting ? "Connecting…" : connected ? "Add account" : failed.has(service.id) ? "Try again" : "Connect",
                  disabled: connectDisabled,
                  onClick: () => onConnect(service.id),
                };
                const addViaMenu = action && connected && !lapsed && !presentation ? action : undefined;
                const accountActions = manageActions?.(service) ?? [];
                const management = addViaMenu
                  ? [{ id: "add", label: "Add another account", disabled: addViaMenu.disabled, onSelect: addViaMenu.onClick }, ...accountActions]
                  : accountActions;
                const detail = presentation?.detail ?? integrationDescription(service);
                return (
                  <div key={service.id} className="mx-connect__row" data-integration-id={service.id} data-testid={`integration-card-${service.id}`} data-expired={lapsed ? "" : undefined}
                    data-preselected={service.id === preselected ? "true" : undefined}>
                    <AppMark name={service.name} logoUrl={service.logoUrl} />
                    <div className="mx-connect__text">
                      <strong>{service.name}</strong>
                      <small title={detail} role={presentation?.detailIsError ? "alert" : undefined} data-error={presentation?.detailIsError ? "" : undefined}>
                        {lapsed ? "Access expired. Reconnect to keep it working." : failed.has(service.id) ? "Sign-in didn't finish" : detail}
                      </small>
                    </div>
                    <div className="mx-connect__actions">
                      {lapsed ? <Pill tone="failed">Reconnect needed</Pill>
                        : connected || presentation?.ready ? <Pill tone="done">{presentation?.ready ? "Ready" : "Connected"}</Pill> : null}
                      {presentation?.accountAction ? (
                        <Button tone="studio" size="sm" variant="ghost" aria-label={presentation.accountAction.label}
                          disabled={presentation.accountAction.disabled} onClick={presentation.accountAction.onClick}>{presentation.accountAction.text}</Button>
                      ) : null}
                      {management.length > 0 ? (
                        <Menu label={`Manage ${service.name}`} align="end" trigger={
                          <Button tone="studio" size="sm" variant="ghost" aria-label={`Manage ${service.name}`} disabled={locked}>Manage</Button>
                        } sections={[{ id: "manage", items: management }]} />
                      ) : null}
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

function AppMark({ name, logoUrl }: { name: string; logoUrl?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="mx-connect__mark" aria-hidden="true">
      {logoUrl && !failed ? <img key={logoUrl} src={logoUrl} alt="" width={18} height={18} referrerPolicy="no-referrer" onError={() => setFailed(true)} />
        : name.charAt(0)}
    </span>
  );
}
