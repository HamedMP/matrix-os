import { useClient } from "@/platform/client";
import { notify } from "@/platform/notifications";
import { shellContext } from "@/platform/shell-context";
import { leaveSettings, useSettings } from "../store";
import { mutateProviderSettings, SettingsRequestError, type MutationInput } from "./api";

const MESSAGES: Record<string, string> = {
  revision_conflict: "Settings changed on this computer. Showing the latest.",
  read_only: "This computer's settings are read only right now.",
};

/**
 * Runs one provider mutation against the latest snapshot. On success the page shows the new
 * snapshot; a login attempt opens its terminal or browser step. Errors stay generic.
 */
export function useProviderMutation() {
  const client = useClient();
  return async (mutation: MutationInput, success?: string): Promise<boolean> => {
    const snapshot = useSettings.getState().provider.snapshot;
    if (!snapshot) return false;
    if (snapshot.access.mode === "read_only") {
      notify({ tone: "warning", title: "Can't change this right now", body: "This computer's runtime is offline. Try again when it's back." });
      return false;
    }
    try {
      const computer = useSettings.getState().computer;
      const result = await mutateProviderSettings(snapshot, mutation, computer);
      if (useSettings.getState().computer !== computer) return true; // switched computers meanwhile; that view reloads its own
      useSettings.getState().setSnapshot(result.snapshot);
      if (result.kind === "login_attempt") {
        const { action } = result.attempt;
        if (action.kind === "open_terminal") {
          // The sign-in runs in a terminal tab; Settings steps aside so the tab is visible.
          leaveSettings();
          shellContext(client).openTab({ kind: "terminal", title: "Sign in", computer, params: { sessionId: action.terminalSessionId } });
        } else if ("url" in action && typeof action.url === "string") {
          window.open(action.url, "_blank", "noopener");
        }
        notify({ tone: "info", title: "Sign-in started", body: "Finish it in the window that opened." });
      } else if (success) {
        notify({ tone: "success", title: success });
      }
      return true;
    } catch (error: unknown) {
      const code = error instanceof SettingsRequestError ? error.code : "unavailable";
      if (code === "revision_conflict") void useSettings.getState().loadProviders({ force: true });
      notify({ tone: "error", title: "Couldn't save", body: MESSAGES[code] ?? "Try again in a moment." });
      return false;
    }
  };
}
