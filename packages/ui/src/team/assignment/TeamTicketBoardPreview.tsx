import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { GitBranch, Play } from "lucide-react";
import { Button } from "../../Button.js";
import { TaskCard } from "../../project-board/TaskCard.js";
import { BOARD_COLUMN_STATUSES, TASK_STATUS_LABEL, type ActorRef } from "../../project-board/types.js";
import { boardPreviewTime, members, tickets, type Assignee } from "./assignment-fixture.js";
import { TicketAssigneePicker } from "./TicketAssigneePicker.js";
import "./ticket-assignment.css";

const previewAgent = { name: "Claude", detail: "Build server · Preview run" };
const featuredTicket = "ENG-733";

/** Development gallery fixture. Assignments and the linked run belong to this mount. */
export function TeamTicketBoardPreview() {
  const [tasks, setTasks] = useState(tickets);
  const [picker, setPicker] = useState<string | null>(null);
  const [runs, setRuns] = useState<Partial<Record<string, Pick<Assignee, "name" | "detail">>>>({});
  const [destination, setDestination] = useState<{ kind: "run" | "workspace"; ticketKey: string } | null>(null);
  const count = (rows: typeof tickets, actor: ActorRef) => rows.filter(task => task.assignee === actor && task.status !== "done").length;
  const totals = members.map(member => ({ ...member, open: member.open + count(tasks, member.actor) - count(tickets, member.actor) }));

  function assign(key: string, member: Assignee) {
    setTasks(previous => previous.map(task => task.key === key ? { ...task, assignee: member.actor } : task));
    setRuns(previous => ({ ...previous, [key]: member.kind === "rabbit" ? member : undefined }));
    setPicker(null);
  }
  function openWorkspace(ticketKey: string) {
    setPicker(null);
    setDestination({ kind: "workspace", ticketKey });
  }
  function startPreviewAgent(ticketKey: string) {
    setPicker(null);
    setRuns(previous => ({ ...previous, [ticketKey]: previewAgent }));
    setDestination({ kind: "run", ticketKey });
  }
  if (destination) {
    const run = destination.kind === "run" ? runs[destination.ticketKey] : undefined;
    return <section className="team-ticket-board"><h2>{destination.ticketKey} · {run?.name ?? "Workspace"}</h2>
      <p>{run?.detail ?? "matrix-os · main"}</p>
      <Button tone="studio" size="sm" variant="outline" onClick={() => setDestination(null)}>Back to board</Button>
    </section>;
  }
  return <section className="team-ticket-board" aria-label="Team ticket board">
    <header><h2>matrix-os</h2><span>hamedmp/matrix-os · main</span></header>
    <div className="team-ticket-sources">Linear · ENG <span>GitHub · matrix-os</span></div>
    <div className="team-ticket-lanes">{BOARD_COLUMN_STATUSES.map(status => {
      const lane = tasks.filter(task => task.status === status);
      return <section className="team-ticket-lane" key={status}><h3>{TASK_STATUS_LABEL[status]} <small>{lane.length}</small></h3>
        {lane.map(task => {
          const assignee = members.find(member => member.actor === task.assignee);
          const avatarColor = assignee?.kind === "rabbit" ? "rabbit" : assignee?.avatarColor;
          return <div key={task.key} className="team-ticket-slot" data-assignee-color={avatarColor}
            data-featured={task.key === featuredTicket || undefined}>
            <Popover.Root open={picker === task.key} onOpenChange={open => setPicker(open ? task.key : null)}>
              <Popover.Anchor asChild><div><TaskCard task={task} members={members} nowMs={boardPreviewTime}
                style={{ border: "none" }} onOpen={() => setPicker(task.key)} /></div></Popover.Anchor>
              {picker === task.key && <TicketAssigneePicker ticketKey={task.key} selected={task.assignee} members={totals} onSelect={member => assign(task.key, member)} />}
            </Popover.Root>
            {task.status !== "done" && <div className="team-ticket-actions">
              <Button tone="studio" size="sm" aria-label={`Start agent for ${task.key}`} onClick={() => startPreviewAgent(task.key)}>
                <Play size={13} aria-hidden />Start agent
              </Button>
              <Button tone="studio" size="sm" variant="outline" aria-label={`Workspace for ${task.key}`} onClick={() => openWorkspace(task.key)}>
                <GitBranch size={13} aria-hidden />Workspace
              </Button>
            </div>}
            {runs[task.key] && <Button tone="studio" size="sm" variant="ghost"
              onClick={() => setDestination({ kind: "run", ticketKey: task.key })}>View {task.key} run</Button>}
          </div>;
        })}
      </section>;
    })}</div>
  </section>;
}
