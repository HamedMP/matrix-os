import { StudioComputerIdSchema, type StudioTabRef } from "@matrix-os/contracts/studio";
import { LocalTerminalAddressSchema } from "../../../../shared/local-terminals";
import { useConnection } from "../../stores/connection";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { useShellSessions } from "../../stores/shell-sessions";
import { useTabs } from "../../stores/tabs";
import { localSessionName, type useLocalTerminals } from "../terminal-window/use-local-terminals";
import { activateStudioTab } from "./studio-actions";

type CreateLocalTerminal = ReturnType<typeof useLocalTerminals>["create"];

export function studioNativeComputerId(sessionName: string): string | null {
  const prefix = localSessionName("");
  if (!sessionName.startsWith(prefix)) return null;
  const parsed = LocalTerminalAddressSchema.safeParse(sessionName.slice(prefix.length));
  if (!parsed.success) return null;
  const slash = parsed.data.indexOf("/");
  return slash < 0 ? "local" : `ssh:${parsed.data.slice(0, slash)}`;
}

/** Use the trusted native session's current slot for every request in the operation. */
export function captureStudioRuntime(computerId: string) {
  const binding = useConnection.getState();
  const { status, api, runtimeSlot, authGeneration, userId, platformHost } = binding;
  if (!api || status !== "signed-in" || !runtimeSlot || !userId || !platformHost || computerId !== `computer:${runtimeSlot}`) return null;
  const generation = captureRuntimeGeneration();
  const current = () => {
    const latest = useConnection.getState();
    return isCurrentRuntimeGeneration(generation) && latest.status === "signed-in" && latest.userId === userId
      && latest.api === api && latest.platformHost === platformHost && latest.runtimeSlot === runtimeSlot && latest.authGeneration === authGeneration;
  };
  const client = api.forSession({ runtimeSlot, authGeneration });
  return { client, current };
}

/** All follows a visible native pane first, then the current hosted computer. */
export async function launchStudioTerminal(selection: string, defaultComputerId: string, createLocal: CreateLocalTerminal, mounted: () => boolean) {
  const { tabs, activeTabId } = useTabs.getState();
  const active = tabs.find(({ id }) => id === activeTabId);
  const computerId = selection === "all" ? (studioNativeComputerId(active?.sessionName ?? "") ?? defaultComputerId) : selection;
  const target = StudioComputerIdSchema.safeParse(computerId);
  if (!target.success || !mounted()) return;
  const native = computerId === "local" || computerId.startsWith("ssh:");
  const binding = captureStudioRuntime(computerId);
  if (!native && !binding) {
    if (computerId === defaultComputerId && useConnection.getState().status !== "signed-in") {
      activateStudioTab(useTabs.getState().openTab({ kind: "terminals", title: "Terminal" }));
    }
    return;
  }
  let background = false;
  const stop = useTabs.subscribe((state) => { if (state.activeTabId !== activeTabId) background = true; });
  try {
    let result: { title: string; sessionName: string; studioRef?: StudioTabRef } | undefined;
    if (native) {
      const machine = computerId.startsWith("ssh:") ? computerId.slice(4) : undefined;
      const id = await createLocal(machine ? { machine } : {});
      if (id && studioNativeComputerId(localSessionName(id)) === computerId) result = { title: id, sessionName: localSessionName(id) };
    } else if (binding) {
      const { client, current } = binding;
      const session = await useShellSessions.getState().create({ ...client, post: (path, body, options) => {
        if (!current() || !mounted()) return Promise.reject(new Error("Studio runtime retired"));
        return client.post(path, body, options);
      } });
      if (!current() || !mounted()) return;
      if (!session) {
        if (!background && useShellSessions.getState().error) {
          activateStudioTab(useTabs.getState().openTab({ kind: "terminals", title: "Terminal" }));
        }
        return;
      }
      result = { title: session.subtitle ?? session.tabId, sessionName: session.name, studioRef: {
        kind: "terminal", computerId: target.data, terminal: { workspaceId: session.workspaceId, tabId: session.tabId },
      } };
    }
    if (!result || !mounted()) return;
    if (background) useTabs.getState().openTerminalInBackground(result.title, result.sessionName, result.studioRef);
    else activateStudioTab(useTabs.getState().openTab({ ...result, kind: "terminal" }));
  } finally { stop(); }
}
