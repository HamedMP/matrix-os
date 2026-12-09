import { LayoutGrid, Plus } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { RabbitSummary } from "@matrix-os/contracts/rabbits";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { useWorkspace } from "@/platform/workspace";
import { Dot, Overline, RabbitAvatar, SearchField, SidebarItem } from "@matrix-os/studio-ui";
import { focusOnRailEnter, openProfile, openTemplates, profileTabId, startHatch, TEMPLATES_TAB } from "./actions";
import { dotTone, groupRabbits, subLine, todayCost } from "./model";
import { useRabbitsLive } from "./store";
import { useTemplateCount } from "./templates-store";

/** Rabbits sidebar (R.1 `3154:115364`): search, New rabbit, your rabbits, org rabbits, templates. */
export function RabbitsSidebar() {
  const client = useClient();
  const { rabbits, status } = useRabbitsLive();
  const templates = useTemplateCount();
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const activeId = useWorkspace((state) => state.activeTabId);
  const groups = groupRabbits(rabbits, query);
  const ctx = () => shellContext(client);
  useEffect(() => { focusOnRailEnter(shellContext(client)); }, [client]);

  const row = (rabbit: RabbitSummary) => {
    const cost = todayCost(rabbit.today);
    return (
      <SidebarItem
        key={rabbit.rabbitId}
        label={rabbit.name}
        sub={subLine(rabbit)}
        lead={<RabbitAvatar fur={rabbit.look.colour} size={26} />}
        dot={<Dot tone={dotTone(rabbit.status.state)} />}
        meta={cost ?? undefined}
        selected={activeId === profileTabId(rabbit.rabbitId)}
        onClick={() => openProfile(ctx(), rabbit)}
      />
    );
  };

  return (
    <div className="flex h-full flex-col gap-px overflow-y-auto px-2 pt-0.5 pb-2">
      <SearchField
        ref={search}
        placeholder="Search rabbits"
        aria-label="Search rabbits"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape") { setQuery(""); search.current?.blur(); } }}
        className="shrink-0"
      />
      <SidebarItem icon={Plus} label="New rabbit" meta="hatch by chat" onClick={() => startHatch(ctx())} />

      <Section label="Your rabbits">
        {groups.mine.map(row)}
        {status === "loading" && rabbits.length === 0 ? <div className="h-[42px]" aria-hidden /> : null}
        {status === "error" && rabbits.length === 0 ? <span className="type-small px-2 py-1.5 text-text-faint">Rabbits didn’t load. They’ll retry.</span> : null}
      </Section>
      {groups.org.length ? <Section label="Org rabbits">{groups.org.map(row)}</Section> : null}
      {query && !groups.mine.length && !groups.org.length ? <span className="type-small px-2 py-1.5 text-text-faint">No rabbit matches “{query}”.</span> : null}

      {!query ? (
        <Section label="Templates">
          <SidebarItem
            icon={LayoutGrid}
            label={templates ? `Rabbit templates · ${templates}` : "Rabbit templates"}
            selected={activeId === TEMPLATES_TAB}
            onClick={() => openTemplates(ctx())}
          />
        </Section>
      ) : null}
    </div>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-px">
      <Overline className="px-2 pt-2.5 pb-1">{label}</Overline>
      {children}
    </div>
  );
}
