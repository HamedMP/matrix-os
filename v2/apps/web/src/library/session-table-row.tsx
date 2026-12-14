import { Button } from "@mos/ui/components/button";
import { StateMark } from "@mos/ui/components/state-mark";
import { useEffect, useState } from "react";

import { chats, useChatState } from "../chat/live";
import { tabOfSession } from "../chat/tabs";
import { formatDuration } from "../chat/timeline";
import { usageOf } from "../chat/usage";
import type { LiveItem } from "./live";
import { type sessionDetails, sessionStatus } from "./session-details";

const cell = "px-2 align-middle";
const formatTokens = new Intl.NumberFormat();

const UsageCells = ({ item }: { readonly item: LiveItem }) => {
  const id = item.sessionIds[0];
  const state = useChatState(
    id && item.kind === "chat" && chats.availability === "available" && tabOfSession(id) ? id : null,
  );
  const [now, setNow] = useState(Date.now);
  const working = state.turns.some((turn) => turn.endedAt === null);
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [working]);
  const usage = usageOf(state, now);
  return (
    <>
      <td className={cell}>{state.turns.length ? formatDuration(usage.ms) : "—"}</td>
      <td className={cell}>{usage.measured ? formatTokens.format(usage.input + usage.output) : "—"}</td>
    </>
  );
};

export const SessionTableRow = ({
  item,
  detail,
  onOpen,
}: {
  readonly item: LiveItem;
  readonly detail: ReturnType<typeof sessionDetails>;
  readonly onOpen: () => void;
}) => (
  <tr className="h-12.5 hover:bg-accent focus-within:bg-accent" onClick={onOpen}>
    <td className={cell}>
      <Button
        type="button"
        variant="ghost"
        className="w-full"
        onClick={(event) => {
          event.stopPropagation();
          onOpen();
        }}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2 text-left [&>svg]:size-4 [&>svg]:shrink-0">
          {item.mark}
          <span className="flex min-w-0 flex-col font-normal">
            <span className="truncate text-body">{item.title}</span>
            <span className="truncate text-caption text-muted-foreground" title={detail.computer?.name}>
              {[item.projectId ? detail.project : (detail.spaces[0]?.name ?? detail.project), detail.computerTag]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </span>
        </span>
      </Button>
    </td>
    <td className={cell}>
      <div className="truncate">{detail.harness}</div>
      {detail.account ? <div className="truncate text-caption text-muted-foreground">{detail.account}</div> : null}
    </td>
    <UsageCells item={item} />
    <td className={cell}>
      <span className="flex items-center justify-between gap-2">
        {sessionStatus[item.status]}
        <StateMark status={item.status} />
      </span>
    </td>
  </tr>
);
