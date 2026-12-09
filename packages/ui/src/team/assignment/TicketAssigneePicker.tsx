import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check } from "lucide-react";
import { Button } from "../../Button.js";
import { Input } from "../../Input.js";
import type { ActorRef } from "../../project-board/types.js";
import type { Assignee } from "./assignment-fixture.js";

export function TicketAssigneePicker({ ticketKey, selected, members, onSelect }: {
  ticketKey: string; selected: ActorRef | null; members: readonly Assignee[]; onSelect: (member: Assignee) => void;
}) {
  const [query, setQuery] = useState("");
  const visible = members.filter(member => (member.name + " " + member.detail).toLowerCase().includes(query.trim().toLowerCase()));
  return <Popover.Portal><Popover.Content className="st-root team-assignment-picker" side="bottom" align="start" sideOffset={4}
    collisionPadding={10} aria-label={`Assign ${ticketKey}`}>
    <Input tone="studio" type="search" aria-label="Find assignee" placeholder={`Assign ${ticketKey} to…`} value={query} onChange={event => setQuery(event.target.value)} />
    {(["person", "rabbit"] as const).map(kind => {
      const options = visible.filter(member => member.kind === kind);
      if (!options.length) return null;
      return <section key={kind}><h3>{kind === "person" ? "People" : "Rabbits"}</h3>
        {options.map(member => <Button key={member.actor} tone="studio" size="md" variant="ghost" aria-pressed={selected === member.actor} onClick={() => onSelect(member)}>
          <span className="team-avatar team-assignment-avatar" data-kind={kind} data-color={member.avatarColor} aria-hidden>{member.name[0]}</span>
          <span><strong>{member.name}</strong><small>{member.detail}</small></span>
          <small>{member.open} open</small>{member.actor === selected && <Check size={14} />}
        </Button>)}
      </section>;
    })}
    {!visible.length && <p role="status">No matching assignees</p>}
    <footer>Runs on its computer · reports on card.</footer>
  </Popover.Content></Popover.Portal>;
}
