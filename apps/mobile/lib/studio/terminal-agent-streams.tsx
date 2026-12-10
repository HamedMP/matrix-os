import { useAuth } from "@clerk/clerk-expo";
import type { StudioComputer } from "@matrix-os/contracts/mobile";
import type { TerminalEventsState } from "@matrix-os/ui/terminal-agents";
import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";

import { useMobileClient } from "@/lib/client";

const MAX_ACTIVE_STREAMS = 20;

type UpdateStream = (key: string, state: TerminalEventsState | undefined) => void;

function TerminalAgentStream({ computerId, baseUrl, streamKey, update }: {
  computerId: string;
  baseUrl: string;
  streamKey: string;
  update: UpdateStream;
}) {
  const client = useMobileClient();
  useEffect(() => {
    const stop = client.computer(computerId).terminals.watchAgentPresence(baseUrl, (state) => update(streamKey, state));
    return () => {
      stop?.();
      update(streamKey, undefined);
    };
  }, [baseUrl, client, computerId, streamKey, update]);
  return null;
}

/** One connection per available computer while Studio v2 is in the foreground. */
export function useTerminalAgentStreams(computers: readonly StudioComputer[]) {
  const { userId } = useAuth();
  const [active, setActive] = useState(AppState.currentState === "active");
  const [byKey, setByKey] = useState<Record<string, TerminalEventsState | undefined>>({});
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => setActive(state === "active"));
    return () => subscription.remove();
  }, []);
  const update: UpdateStream = useCallback((key, state) => {
    setByKey((previous) => {
      if (previous[key] === state) return previous;
      if (state) return { ...previous, [key]: state };
      const { [key]: _removed, ...rest } = previous;
      return rest;
    });
  }, []);

  const targets = active
    ? computers.filter((computer) => computer.availability === "available").slice(0, MAX_ACTIVE_STREAMS)
    : [];
  const states: Record<string, TerminalEventsState | undefined> = {};
  const subscriptions = targets.map((computer) => {
    const streamKey = JSON.stringify([userId, computer.id, computer.baseUrl]);
    states[computer.id] = byKey[streamKey];
    return <TerminalAgentStream key={streamKey} computerId={computer.id} baseUrl={computer.baseUrl} streamKey={streamKey} update={update} />;
  });
  return { states, subscriptions };
}
