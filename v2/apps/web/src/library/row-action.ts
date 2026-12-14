import { isLiveSpaceId, type MatrixClient, type WorldSnapshot } from "@mos/client";
import { toast } from "@mos/ui/lib/toast";

import { portFor, requestRowAction } from "../terminal/end-terminal";
import { busyProgram, factsFor } from "../terminal/facts";
import type { LiveItem } from "./live";
import type { Scope } from "./scope";

export const rowAction = (
  item: LiveItem,
  slot: string,
  scope: Scope,
  world: WorldSnapshot,
  dispatch: MatrixClient["dispatch"],
) => {
  const id = item.sessionIds[0];
  const space = scope.kind === "space" ? world.spaces.find((s) => s.id === scope.spaceId) : undefined;
  const computer = world.computers.find((c) => c.id === item.computerId);
  const key = `computer:${item.computerId}`;
  const live = id?.startsWith("ses_live-");
  const port = item.kind !== "chat" ? portFor(key) : null;
  const fact = id ? factsFor(port?.facts() ?? [], id) : undefined;
  const title = item.session?.name || item.title;
  const saved = space && !isLiveSpaceId(space.id) && id && space.sessionIds.includes(id);
  if (
    saved &&
    !live &&
    !item.localTerminal &&
    !fact &&
    !id.startsWith("ses_child-") &&
    (item.kind === "chat" || (item.status !== "working" && item.status !== "needs-you"))
  ) {
    return {
      label: `Remove ${title} from ${space.name}`,
      close: () =>
        requestRowAction({
          slot,
          title,
          action: "Remove",
          detail: `Remove from ${space.name} only. The session stays available elsewhere.`,
          run: async () => {
            const result = dispatch({ type: "unlinkSession", spaceId: space.id, sessionId: id });
            if (!result.ok)
              toast({ title: "Could not remove this session", body: "Check the Space and try again.", tone: "failed" });
          },
        }),
    };
  }
  const end = async () => {
    try {
      if (!id || !port || portFor(key) !== port || (live && computer?.isThisComputer))
        throw new Error("Missing computer");
      await port.end(id);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      toast({ title: `Could not end ${title}`, body: "Check the computer connection and try again.", tone: "failed" });
    }
  };
  return {
    label: `End ${title}`,
    close: () => {
      const current = id && factsFor(port?.facts() ?? [], id);
      if (!live && current?.process && !busyProgram(current)) return void end();
      requestRowAction({
        slot,
        title,
        action: "End",
        detail: `This stops work on ${computer?.name ?? "this computer"} in every attached app. Child terminals may stop too.`,
        run: end,
      });
    },
  };
};
