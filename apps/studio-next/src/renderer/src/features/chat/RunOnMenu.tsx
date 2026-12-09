import type { CanonicalProviderCatalog } from "@matrix-os/contracts";
import { AgentMark, ComputerMark, ComposerContext, Icon, InfoTip, Menu, MenuItem, MenuLabel, MenuSeparator, Pill } from "@matrix-os/studio-ui";
import { Check, Monitor } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useClient } from "@/platform/client";
import type { StudioComputer } from "@/platform/computers";
import { useComputers } from "@/platform/use-computers";
import { harnessLogins, harnessName, harnessOf, type HarnessLogin } from "./catalog";
import { loadCatalog, useChatStore } from "./store";

/**
 * 93.5 Chat · run on a computer (3509:249049): the computer item under the composer opens
 * "Run on" (each computer with the harnesses it can run) and the selected computer's harness
 * logins. A new chat can move; a started chat stays on its computer.
 */
export type { HarnessLogin };

function summary(computer: StudioComputer, catalog: CanonicalProviderCatalog | null | undefined): string {
  if (computer.health === "offline") return "Offline";
  if (!catalog) return "Checking…";
  const names = [...new Set(catalog.instances.filter((instance) => instance.availability === "available").map((instance) => harnessName(instance.driverKind)))];
  return names.length ? names.join(" · ") : "No harness signed in";
}

export function RunOnMenu({ slot, label, canMove, onMove, onHarness, onSignIn, fixture, defaultOpen = false }: {
  slot: string;
  label: string;
  /** False once the chat has started: it stays on its computer. */
  canMove: boolean;
  onMove(slot: string): void;
  onHarness(instanceId: string): void;
  onSignIn(): void;
  /** DESIGN FIXTURE (dev `?fixture=figma`): drawn harness lists instead of each computer's catalog. */
  fixture?: { summaries: Record<string, string>; logins: HarnessLogin[] };
  defaultOpen?: boolean;
}) {
  const client = useClient();
  const anchor = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(defaultOpen);
  const { computers } = useComputers();
  const catalogs = useChatStore((state) => state.catalogs);
  useEffect(() => {
    if (!open || fixture) return;
    for (const computer of computers) {
      if (computer.health !== "offline" && !useChatStore.getState().catalogs[computer.slot]) void loadCatalog(client, computer.slot);
    }
  }, [client, computers, fixture, open]);
  const here = computers.find((computer) => computer.slot === slot);
  const logins = fixture?.logins ?? harnessLogins(catalogs[slot]?.catalog ?? null, catalogs[slot]?.keyless);
  // The current computer leads; focus starts on it (not on the "i" tip, which would pop open).
  const ordered = [...computers].sort((a, b) => Number(b.slot === slot) - Number(a.slot === slot));
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => document.querySelector<HTMLElement>("[role=menu][aria-label='Run on'] [aria-current=true]")?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);
  const subtitle = (computer: StudioComputer) => (fixture ? fixture.summaries[computer.slot] ?? "" : summary(computer, catalogs[computer.slot]?.catalog));
  return (
    <span ref={anchor} className="inline-flex">
      <ComposerContext icon={Monitor} label={label} title="Run on" onClick={() => setOpen((was) => !was)} />
      <Menu anchor={anchor} open={open} onClose={() => setOpen(false)} label="Run on" side="top" width={356} autoFocus={false}>
        <MenuLabel>RUN ON</MenuLabel>
        {ordered.map((computer) => (
          <MenuItem
            key={computer.slot}
            role="menuitemradio"
            className="h-11!"
            disabled={computer.health === "offline" || (!canMove && computer.slot !== slot)}
            selected={computer.slot === slot}
            lead={<ComputerMark identity={computer.identity} />}
            trail={computer.slot === slot ? <Icon icon={Check} size={14} className="shrink-0 text-text-primary" /> : undefined}
            onSelect={() => { onMove(computer.slot); setOpen(false); }}
          >
            <span className="flex flex-col">
              <span className="type-body-medium truncate text-text-primary">{computer.label}</span>
              <span className="type-caption truncate text-text-muted">{subtitle(computer)}</span>
            </span>
          </MenuItem>
        ))}
        <MenuSeparator />
        <div className="flex items-center pr-2">
          <span className="flex-1"><MenuLabel>{`HARNESSES ON ${(here?.label ?? label).toUpperCase()}`}</MenuLabel></span>
          <InfoTip label="About harness logins" side="top">Each computer keeps its own logins. A harness signed in here runs here; sign in once per computer.</InfoTip>
        </div>
        {logins.length === 0 ? <span className="type-small px-2 py-1.5 text-text-muted">Checking harnesses…</span> : null}
        {logins.map((login) => (
          <MenuItem
            key={login.driverKind}
            lead={<AgentMark agent={harnessOf(login.driverKind)} letter={harnessName(login.driverKind).slice(0, 1)} />}
            trail={<Pill tone={login.tone}>{login.label}</Pill>}
            onSelect={() => { setOpen(false); if (login.ready) onHarness(login.instanceId); else onSignIn(); }}
          >
            {harnessName(login.driverKind)}
          </MenuItem>
        ))}
      </Menu>
    </span>
  );
}
