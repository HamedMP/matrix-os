import { useId, useRef, useState } from "react";
import { GripVertical, X } from "lucide-react";
import type { PoolMember } from "@matrix-os/contracts/ai-accounts";
import { IconButton } from "../studio/primitives/IconButton.js";
import { AccountMark, type AccountObservation } from "./AccountQuotaList.js";

export function PoolFallbackOrder({ members, observations, onReorder, onRemove }: {
  members: PoolMember[];
  observations?: Readonly<Record<string, AccountObservation>>;
  onReorder(members: PoolMember[]): void;
  onRemove(member: PoolMember): void;
}) {
  const dragged = useRef<string | null>(null);
  const instructions = useId();
  const [announcement, setAnnouncement] = useState("");
  const eligible = members.filter(member => member.enabled && member.autoSwitchTarget);
  const move = (from: number, to: number) => {
    if (from < 0 || to < 0 || to >= eligible.length || from === to) return;
    const reordered = [...eligible];
    reordered.splice(to, 0, ...reordered.splice(from, 1));
    let position = 0;
    onReorder(members.map(member => member.enabled && member.autoSwitchTarget ? reordered[position++]! : member));
    setAnnouncement(`${reordered[to]!.label}, position ${to + 1} of ${eligible.length}.`);
  };
  return <>
    <h4>Fallback order</h4>
    <span className="sr-only" id={instructions}>Use the up and down arrow keys to change fallback order.</span>
    <span className="sr-only" role="status" aria-live="polite">{announcement}</span>
    <ol className="mx-pool__list" aria-label="Fallback order">{eligible.map((member, index) => {
      const observed = observations?.[member.accountRef];
      return <li className="mx-pool__member" key={member.id}
        onDragOver={event => { if (dragged.current) event.preventDefault(); }}
        onDrop={event => {
          event.preventDefault();
          move(eligible.findIndex(item => item.id === dragged.current), index);
          dragged.current = null;
        }}>
        <IconButton icon={GripVertical} label={`Reorder ${member.label}`} draggable aria-describedby={instructions}
          onDragStart={event => {
            dragged.current = member.id;
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", member.label);
          }}
          onDragEnd={() => { dragged.current = null; }}
          onKeyDown={event => {
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            move(index, index + (event.key === "ArrowUp" ? -1 : 1));
          }} />
        <span className="mx-pool__order">{index + 1}</span>
        <AccountMark member={member} observation={observed} />
        <span className="mx-pool__label">{member.label}</span>
        {observed?.fallbackDetail && <small>{observed.fallbackDetail}</small>}
        <IconButton className="mx-pool__remove" icon={X} label={`Remove ${member.label}`} onClick={() => onRemove(member)} />
      </li>;
    })}</ol>
  </>;
}
