import { ChevronRight, Gauge, Plus } from "lucide-react";
import { Button, Icon, Select, SettingsRow, Switch, type SelectOption } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { useComputers } from "@/platform/use-computers";
import { useAllSessionRows } from "@/features/studio/use-sessions";
import { useComputerNames } from "@/features/computers/labels";
import { computerCards, relativeTime, type ComputerCard } from "@/features/computers/model";
import { openAddComputer, openComputerSettings } from "@/features/computers/open";
import { ComputerTile, StateChip } from "@/features/computers/parts";
import { useComputeNodes } from "@/features/computers/store";
import { useLocalPrefs } from "../data/local-prefs";
import { saveOwnerPref, useOwnerPrefs } from "../data/owner-prefs";
import { OwnerPrefTip } from "../OwnerPrefTip";
import { Card, Section, SkeletonRows } from "../parts";
import { useSettings } from "../store";

/** Figma DESIGN FIXTURE sub-lines for 3g.8 (`?fixture=figma`): the platform inventory has no region or ssh target yet. */
const FIGMA_SUB: Record<string, string> = { "slot:primary": "Matrix computer · eu-central", "slot:this-mac": "Local", "slot:build-server": "SSH · matrix@build-server.local", "slot:old-laptop": "SSH · last seen 3 days ago" };

/** One line under a computer's name: what it is and where (3g.8). */
export function computerLine(card: ComputerCard, now = Date.now()): string {
  if (card.node) return card.node.online ? `Node · ${card.columns[0]?.value ?? ""}` : `Node · last seen ${relativeTime(card.node.lastSeenAt, now)}`;
  if (card.kind === "cloud") return card.slot === "primary" ? "Matrix computer · main" : "Matrix computer";
  if (card.kind === "this-mac") return "Local";
  if (card.state === "offline") return "SSH · offline";
  return card.columns[0]?.value && card.columns[0].value !== "SSH" ? `SSH · ${card.columns[0].value}` : "SSH";
}

/** Inventory computers and paired nodes, with chosen names applied. */
export function useComputerCards(): { cards: ComputerCard[]; loading: boolean; failed: boolean } {
  const { computers, status } = useComputers();
  const { nodes } = useComputeNodes();
  const rows = useAllSessionRows();
  const names = useComputerNames((state) => state.names);
  const cards = computerCards(computers, nodes, rows, Date.now()).map((card) => (names[card.id] && card.node ? { ...card, name: names[card.id]! } : card));
  return { cards, loading: status === "loading" && computers.length === 0, failed: status === "error" && computers.length === 0 };
}

/** 3g.8 Settings · Computers (`3049:12637`): every computer with live state; the chevron opens its page. Then where new work starts. */
export function ComputersPage() {
  const { computers } = useComputers();
  const { cards, loading, failed } = useComputerCards();
  const openDetail = useSettings((state) => state.open);
  const prefs = useLocalPrefs();
  const mode = useOwnerPrefs("computer-defaults");
  const fixture = fixtureActive("figma");
  const options: SelectOption<string>[] = computers.filter((computer) => computer.health !== "offline").map((computer) => ({ value: computer.slot, label: computer.label }));
  const defaultComputer = options.some((option) => option.value === prefs.defaultComputer) ? prefs.defaultComputer : options[0]?.value ?? "primary";
  return (
    <>
      <Section
        title="Your computers"
        action={(
          <span className="flex items-center gap-1.5">
            {cards.some((card) => card.node) ? <Button size="sm" variant="ghost" icon={Gauge} onClick={() => openComputerSettings("nodes")}>Capacity</Button> : null}
            <Button size="sm" variant="outline" icon={Plus} onClick={() => openAddComputer()}>Add computer</Button>
          </span>
        )}
      >
        <Card label="Your computers">
          {loading ? <SkeletonRows count={2} height={57} /> : null}
          {failed ? <p className="type-small m-0 px-4 py-4 text-text-muted">Couldn't list your computers. Try again in a moment.</p> : null}
          {cards.map((card) => (
            <button
              key={card.id}
              type="button"
              onClick={() => openDetail("computers", card.id)}
              aria-label={`${card.name}, ${card.state}. Open its settings`}
              className="flex h-[57px] w-full items-center gap-3 border-b border-border-default px-4 text-left hover:bg-surface-hover"
            >
              <ComputerTile kind={card.kind} size={28} dim={card.state === "offline"} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="type-body-medium truncate text-text-primary">{card.name}</span>
                <span className="type-small truncate text-text-muted">{fixture && FIGMA_SUB[card.id] ? FIGMA_SUB[card.id] : computerLine(card)}</span>
              </span>
              <StateChip state={card.state} />
              <Icon icon={ChevronRight} size={14} className="ml-2 text-text-muted" />
            </button>
          ))}
        </Card>
      </Section>
      <Section title="Defaults" className="mt-7" action={<OwnerPrefTip mode={mode["computer-defaults"]} />}>
        <Card>
          <SettingsRow title="New terminals and chats start on" control={options.length ? <Select label="New terminals and chats start on" value={defaultComputer} options={options} onChange={(value) => void saveOwnerPref("computer-defaults", { defaultComputer: value })} /> : <span className="type-small text-text-faint">No computer online</span>} />
          <SettingsRow title="Keep agents running when Matrix closes" description="Matrix computers and SSH servers only." control={<Switch label="Keep agents running when Matrix closes" checked={prefs.keepAgentsRunning} onChange={(value) => void saveOwnerPref("computer-defaults", { keepAgentsRunning: value })} />} />
        </Card>
      </Section>
    </>
  );
}
