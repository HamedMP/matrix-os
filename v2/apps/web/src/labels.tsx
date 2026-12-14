import type { AiAccount, Computer, Session, Space } from "@mos/contracts";
import type { Status } from "@mos/ui/components/status";
import {
  Bot,
  Box,
  Cloud,
  Feather,
  Laptop,
  Layers,
  MessageSquare,
  Rocket,
  Server,
  Sparkles,
  SquareTerminal,
} from "lucide-react";

export const sessionIcon = (session: Session) => {
  if (session.kind === "chat") return <MessageSquare />;
  if (session.kind === "terminal") return <SquareTerminal />;
  return session.harness === "Codex" ? <Bot /> : <Sparkles />;
};

export const sessionSubtitle = (session: Session, accounts: readonly AiAccount[], projectName: string | undefined) => {
  if (session.kind === "agent") {
    const account = accounts.find((candidate) => candidate.id === session.accountId);
    return [session.harness, account?.label].filter(Boolean).join(" · ");
  }
  const kind = session.kind === "chat" ? "Chat" : "Terminal";
  return projectName ? `${kind} · ${projectName}` : kind;
};

export const computerIcon = (computer: Computer) => {
  if (computer.connection === "cloud") return <Cloud />;
  if (computer.isThisComputer) return <Laptop />;
  return <Server />;
};

const connectionLabels: Record<Computer["connection"], string> = {
  local: "Local",
  ssh: "SSH",
  cloud: "Matrix cloud",
  relay: "Relay",
};

export const computerMeta = (computer: Computer) => {
  if (computer.reachability === "retrying") return "Retrying";
  if (computer.reachability === "offline") return "Offline";
  return connectionLabels[computer.connection];
};

export const computerStatus = (computer: Computer): Status => {
  if (computer.reachability === "online") return "done";
  if (computer.reachability === "retrying") return "working";
  return "idle";
};

export const connectionLabel = (computer: Computer) => connectionLabels[computer.connection];

const spaceIcons: Record<Space["icon"], typeof Rocket> = {
  rocket: Rocket,
  layers: Layers,
  feather: Feather,
  box: Box,
};

export const spaceIcon = (space: Space) => {
  const Icon = spaceIcons[space.icon];
  return <Icon />;
};

export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
