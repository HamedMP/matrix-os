import type { AiAccount, Computer, ComputerIcon, Session } from "@mos/contracts";
import { PlaceIcon } from "@mos/ui/components/place-icon";
import type { Status } from "@mos/ui/components/status";
import { Bot, Cloud, Laptop, MessageSquare, Monitor, Server, Sparkles, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";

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

const computerGlyphs: Record<ComputerIcon, ReactNode> = {
  laptop: <Laptop />,
  desktop: <Monitor />,
  server: <Server />,
  cloud: <Cloud />,
};

export const computerIconKind = (computer: Computer): ComputerIcon => {
  if (computer.icon) return computer.icon;
  if (computer.connection === "cloud") return "cloud";
  return computer.isThisComputer ? "laptop" : "server";
};

export const computerIcon = (computer: Computer) => {
  const glyph = computerGlyphs[computerIconKind(computer)];
  return computer.color ? <PlaceIcon icon={glyph} letter={computer.name} color={computer.color} /> : glyph;
};

const connectionLabels: Record<Computer["connection"], string> = {
  local: "Local",
  ssh: "SSH",
  cloud: "Matrix cloud",
  relay: "Relay",
};

export const computerMeta = (computer: Computer) => {
  if (computer.reachability === "connecting") return "Connecting";
  if (computer.reachability === "retrying") return "Retrying";
  if (computer.reachability === "offline") return "Offline";
  return connectionLabels[computer.connection];
};

export const computerStatus = (computer: Computer): Status => {
  if (computer.reachability === "online") return "done";
  if (computer.reachability === "retrying" || computer.reachability === "connecting") return "working";
  return "idle";
};

export const connectionLabel = (computer: Computer) => connectionLabels[computer.connection];

export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

const thisDeviceName = () => (navigator.userAgent.includes("Mac") ? "Mac" : "This PC");

/** A short computer name for tags where sessions from several computers mix. */
export const computerShortName = (computer: Computer) =>
  computer.isThisComputer ? thisDeviceName() : (computer.name.split(/[\s._-]/)[0] || computer.name).slice(0, 10);
