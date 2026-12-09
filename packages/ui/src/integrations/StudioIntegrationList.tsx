"use client";

import { useEffect, useRef, useState } from "react";
import { buildIntegrationSections, integrationDescription, type IntegrationCatalogItem } from "@matrix-os/contracts/integration-marketplace";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import type { IntegrationRowPresentation } from "./IntegrationMarketplace.js";

const SHOWN_PER_SECTION = 5;

/**
 * Studio Settings › Connect apps (Figma 3g.4 `3048:12110`): one flat search, a Connected card first, then one card
 * of one-line rows per category with its Connect action. Same catalog, sections and actions as the window marketplace.
 */
export function StudioIntegrationList<T extends IntegrationCatalogItem>({
  services, connectedIds, connectingId, onConnect, rowPresentation, failedIds, lockWhileConnecting = true, addAccounts = true,
  preselectId = null, onPreselectShown,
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
}) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const shownPreselect = useRef<string | null>(null);
  const failed = new Set(failedIds);
  const sections = buildIntegrationSections(services, { query, connectedIds, leading: { title: "Connected", ids: connectedIds } });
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

  return (
    <div className="mx-connect" data-testid="integrations-grid" ref={listRef}>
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
                const presentation = rowPresentation?.(service);
                const connecting = connectingId === service.id;
                const action = presentation ? presentation.action : connected && !addAccounts ? undefined : {
                  label: connected ? `Add another ${service.name} account` : failed.has(service.id) ? `Try connecting ${service.name} again` : `Connect ${service.name}`,
                  text: connecting ? "Connecting…" : connected ? "Add account" : failed.has(service.id) ? "Try again" : "Connect",
                  disabled: lockWhileConnecting && Boolean(connectingId),
                  onClick: () => onConnect(service.id),
                };
                const detail = presentation?.detail ?? integrationDescription(service);
                return (
                  <div key={service.id} className="mx-connect__row" data-integration-id={service.id} data-testid={`integration-card-${service.id}`}
                    data-preselected={service.id === preselected ? "true" : undefined}>
                    <AppMark name={service.name} logoUrl={service.logoUrl} />
                    <div className="mx-connect__text">
                      <strong>{service.name}</strong>
                      <small title={detail} role={presentation?.detailIsError ? "alert" : undefined} data-error={presentation?.detailIsError ? "" : undefined}>
                        {failed.has(service.id) ? "Sign-in didn't finish" : detail}
                      </small>
                    </div>
                    <div className="mx-connect__actions">
                      {connected || presentation?.ready ? <Pill tone="done">{presentation?.ready ? "Ready" : "Connected"}</Pill> : null}
                      {presentation?.accountAction ? (
                        <Button tone="studio" size="sm" variant="ghost" aria-label={presentation.accountAction.label}
                          disabled={presentation.accountAction.disabled} onClick={presentation.accountAction.onClick}>{presentation.accountAction.text}</Button>
                      ) : null}
                      {action ? (
                        <Button tone="studio" size="sm" variant={connected ? "ghost" : "outline"} aria-label={action.label}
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
