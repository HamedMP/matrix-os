import { Pin, PinOff } from "lucide-react";
import { registerSidebarRowMenu, type RowMenuContext } from "../registry/registries.js";

type TerminalPin = { pinned?: boolean; revision?: number };

export function registerTerminalPinMenu(prefix: string, sessionOf: (ctx: RowMenuContext) => TerminalPin | undefined,
  update: (ctx: RowMenuContext, pinned: boolean, revision: number) => void) {
  for (const pinned of [true, false]) {
    const matches = (session: TerminalPin | undefined) => session?.revision !== undefined && Boolean(session.pinned) !== pinned;
    registerSidebarRowMenu({
      id: prefix + (pinned ? ".pin" : ".unpin"), rowKinds: ["session"], group: "open", order: 40,
      label: pinned ? "Pin" : "Unpin", icon: pinned ? Pin : PinOff, when: ctx => matches(sessionOf(ctx)),
      run: ctx => {
        const session = sessionOf(ctx);
        if (session?.revision !== undefined && matches(session)) update(ctx, pinned, session.revision);
      },
    });
  }
}
