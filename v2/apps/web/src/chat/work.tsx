import { WorkGroup, WorkRow } from "@mos/ui/components/work-log";
import {
  Bot,
  Brain,
  FilePen,
  FileText,
  Globe,
  ListChecks,
  MessageSquare,
  Search,
  ShieldCheck,
  ShieldX,
  SquareTerminal,
  Wrench,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { stepsLabel, workSummary, type TurnView, type WorkEntry } from "./timeline";
import { toolLabel, type ToolKind } from "./tool-label";

const toolIcons: Record<ToolKind, ReactNode> = {
  command: <SquareTerminal />,
  read: <FileText />,
  edit: <FilePen />,
  search: <Search />,
  web: <Globe />,
  plan: <ListChecks />,
  agent: <Bot />,
  tool: <Wrench />,
};

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const EntryRow = ({ entry }: { entry: WorkEntry }) => {
  switch (entry.kind) {
    case "tool": {
      const label = toolLabel(entry.call);
      const state =
        entry.call.status === "running" ? "running" : entry.call.status === "completed" ? "done" : entry.call.status;
      return <WorkRow icon={toolIcons[label.kind]} verb={label.verb} detail={label.detail} state={state} />;
    }
    case "thought":
      return <WorkRow icon={<Brain />} verb="Thought" detail={oneLine(entry.text)} state="done" prose />;
    case "note":
      return <WorkRow icon={<MessageSquare />} verb="Said" detail={oneLine(entry.text)} state="done" prose />;
    case "approval": {
      const approved = entry.approval.state === "approved";
      return (
        <WorkRow
          icon={approved ? <ShieldCheck /> : <ShieldX />}
          verb={approved ? "You approved" : entry.approval.state === "denied" ? "You denied" : "Not answered"}
          detail={oneLine(entry.approval.command)}
          state={approved ? "done" : "cancelled"}
        />
      );
    }
  }
};

export const TurnWork = ({ view }: { view: TurnView }) => {
  const [opened, setOpened] = useState<boolean | null>(null);
  if (view.work.length === 0) return null;
  const open = opened ?? view.running;
  const shown = view.running && opened === null ? view.work.slice(-6) : view.work;
  return (
    <WorkGroup
      label={workSummary(view)}
      {...(view.steps > 0 ? { detail: stepsLabel(view.steps) } : {})}
      open={open}
      onToggle={() => setOpened(!open)}
    >
      {shown.map((entry) => (
        <EntryRow key={entry.id} entry={entry} />
      ))}
    </WorkGroup>
  );
};
