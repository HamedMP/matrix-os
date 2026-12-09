import { Laptop, LayoutGrid, Plus, Server } from "lucide-react";
import type { RabbitSummary } from "@matrix-os/contracts/rabbits";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import type { ReactNode } from "react";
import { Button, MachineChip, Mascot3D, NeedMeter, Pill, RabbitAvatar } from "@matrix-os/studio-ui";
import { openProfile, openTemplates, startHatch } from "./actions";
import { countLine, groupRabbits, needsSummary, STATE_PILL, todayCost } from "./model";
import { useRabbitsLive } from "./store";

/** Rabbits gallery (R.1 `3154:115928`, Dark R.1d `3173:136577`): your rabbits, then org rabbits, as 300px cards. */
export function RabbitsGallery() {
  const client = useClient();
  const { rabbits, status } = useRabbitsLive();
  const groups = groupRabbits(rabbits);
  const ctx = () => shellContext(client);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface-base">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border-default pr-3 pl-5">
        <h1 className="type-body-medium text-text-primary">Your rabbits</h1>
        {status === "ready" ? <span className="type-small text-text-muted">{countLine(groups)}</span> : null}
        <span className="min-w-0 flex-1" />
        <Button size="sm" variant="outline" icon={LayoutGrid} onClick={() => openTemplates(ctx())}>Templates</Button>
        <Button size="sm" variant="primary" icon={Plus} onClick={() => startHatch(ctx())}>New rabbit</Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
        {status === "error" && rabbits.length === 0 ? (
          <EmptyCard title="Rabbits didn’t load" body="Your computer didn’t answer. This retries on its own." />
        ) : status === "ready" && groups.mine.length === 0 ? (
          <EmptyCard title="Make your first rabbit" body="Describe a role to hatch your first rabbit." action={<Button size="sm" variant="primary" icon={Plus} onClick={() => startHatch(ctx())}>New rabbit</Button>} />
        ) : (
          <div className="flex flex-wrap content-start gap-3">
            {groups.mine.map((rabbit) => <RabbitCard key={rabbit.rabbitId} rabbit={rabbit} onOpen={() => openProfile(ctx(), rabbit)} />)}
          </div>
        )}
        {groups.org.length ? (
          <>
            <h2 className="type-heading text-text-primary">Org rabbits</h2>
            <div className="flex flex-wrap content-start gap-3">
              {groups.org.map((rabbit) => <RabbitCard key={rabbit.rabbitId} rabbit={rabbit} onOpen={() => openProfile(ctx(), rabbit)} />)}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

export function homeIcon(kind: RabbitSummary["home"]["kind"]) {
  return kind === "local" ? Laptop : Server;
}

/** Rabbit card (R.1 "Rabbit / …" `3154:115670`): 56px head, name and career, state pill, home chip, today, needs. */
function RabbitCard({ rabbit, onOpen }: { rabbit: RabbitSummary; onOpen(): void }) {
  const pill = STATE_PILL[rabbit.status.state];
  const cost = todayCost(rabbit.today);
  const needs = needsSummary(rabbit.needs);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${rabbit.name}, ${pill.label}`}
      className="flex w-[300px] shrink-0 flex-col gap-2.5 overflow-hidden rounded-xl border border-border-default bg-surface-base p-3.5 text-left transition-colors duration-100 hover:bg-surface-hover"
    >
      <span className="flex w-full items-center gap-2">
        <RabbitAvatar fur={rabbit.look.colour} size={56} />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-[15px] leading-5 font-semibold text-text-primary">{rabbit.name}</span>
          <span className="type-small truncate text-text-muted">{rabbit.isMatrixRabbit ? `${rabbit.career} · everywhere` : rabbit.career}</span>
        </span>
        <span className="min-w-0 flex-1" />
        <Pill tone={pill.tone}>{pill.label}</Pill>
      </span>
      <span className="flex w-full items-center gap-2">
        <MachineChip name={rabbit.home.label} icon={homeIcon(rabbit.home.kind)} state={rabbit.status.state === "offline" ? "offline" : "connected"} />
        <span className="min-w-0 flex-1" />
        {cost ? <span className="type-small text-text-muted">Today {cost}</span> : null}
      </span>
      {needs !== null ? <NeedMeter label="Needs" percent={needs} /> : null}
    </button>
  );
}

function EmptyCard({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="flex h-[392px] w-full max-w-[358px] flex-col items-center justify-center gap-2 rounded-xl border border-border-default bg-surface-base p-6 text-center">
      <Mascot3D name="ops-leaf" size={64} />
      <span className="type-heading text-text-primary">{title}</span>
      <span className="type-small text-text-muted">{body}</span>
      {action}
    </div>
  );
}
