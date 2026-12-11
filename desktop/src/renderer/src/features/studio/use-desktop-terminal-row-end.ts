import { useEffect, useLayoutEffect, useRef } from "react";
import { useComputerBinding } from "@matrix-os/ui/computers";
import { leaves } from "@matrix-os/ui/terminal-pane-tree";
import type { RowMenuContext, StudioTerminalPresence } from "@matrix-os/ui/studio";
import { toast } from "sonner";
import { LOCAL_TERMINAL_SESSION_PREFIX, type LocalTerminalFact } from "../../../../shared/local-terminals";
import { useShellSessions } from "../../stores/shell-sessions";
import { useStudioPaneTrees } from "../../stores/studio/studio-pane-trees";
import { activeStudioTab, activeStudioTabId } from "../../lib/studio-terminal-host";
import { bindGuardedTerminalEnd } from "./guarded-terminal-end";
import { STUDIO_CLOSE_TERMINAL_PANE, type StudioCloseRequest } from "./close-focused-terminal";
import { runningProgram, useEndTerminalRequest } from "./EndTerminalDialog";
import { activeStudioMainTerminal, useStudioMainTerminal } from "./studio-main-terminal";
import { bindTerminalRowEndMenu } from "./terminal-row-menu";

export const STUDIO_ROW_END_CONFIRM_ID = "studio-terminal-row-end";

export function useDesktopTerminalRowEnd(
  computerId: string,
  localFacts: ReadonlyMap<string, LocalTerminalFact>,
  presenceOf: (name: string) => StudioTerminalPresence | null,
  titleOf: (name: string) => string,
) {
  const bindingState = useComputerBinding();
  const resolve = (ctx: RowMenuContext) => {
    const nativeComputer = ctx.id.includes("/") ? `ssh:${ctx.id.split("/")[0]}` : "local";
    const native = ctx.computerId === nativeComputer ? localFacts.get(ctx.id) : undefined;
    if (native && !native.finished) {
      const name = `${LOCAL_TERMINAL_SESSION_PREFIX}${native.id}`;
      const end = bindGuardedTerminalEnd(name);
      return end ? { name, end, title: titleOf(name), program: presenceOf(name)?.program?.name ?? null } : null;
    }
    if (ctx.computerId !== computerId || !ctx.incarnation || bindingState.status !== "bound") return null;
    const listed = useShellSessions.getState().sessions.find((session) => session.name === ctx.id && session.incarnation === ctx.incarnation);
    if (!listed) return null;
    const end = bindGuardedTerminalEnd(listed.name, bindingState.binding);
    const program = presenceOf(listed.name)?.program;
    return end ? { name: listed.name, end, title: titleOf(listed.name), program: program === undefined ? runningProgram(listed) : program?.name ?? null } : null;
  };
  const current = useRef(resolve);
  useLayoutEffect(() => { current.current = resolve; });

  useEffect(() => {
    let mounted = true;
    const dispose = bindTerminalRowEndMenu({
      canEnd: (ctx) => Boolean(current.current(ctx)),
      end: (ctx) => {
        const target = current.current(ctx);
        if (!target) return;
        const main = activeStudioMainTerminal(useStudioMainTerminal.getState().selection, activeStudioTabId());
        const tab = main?.tab ?? activeStudioTab();
        const tree = tab ? useStudioPaneTrees.getState().trees[tab.id]?.tab : undefined;
        if (tab && (tree ? leaves(tree.root).some((leaf) => leaf.terminal === target.name) : tab.sessionName === target.name)) {
          const close = new CustomEvent<StudioCloseRequest>(STUDIO_CLOSE_TERMINAL_PANE, {
            detail: { tabId: tab.id, intent: "end", terminal: target.name }, cancelable: true,
          });
          if (!window.dispatchEvent(close)) return;
        }
        const currentTarget = () => mounted && Boolean(current.current(ctx));
        if (!target.program) {
          void target.end().then((ended) => { if (!ended && mounted) toast.error("Couldn't end this terminal."); });
          return;
        }
        useEndTerminalRequest.getState().request({
          tabId: STUDIO_ROW_END_CONFIRM_ID, sessionName: target.name, title: target.title, program: target.program,
          shortcut: { currentTarget, end: target.end, closeView: () => undefined },
        });
      },
    });
    return () => {
      mounted = false;
      dispose();
      if (useEndTerminalRequest.getState().pending?.tabId === STUDIO_ROW_END_CONFIRM_ID) useEndTerminalRequest.getState().clear();
    };
  }, []);
}
