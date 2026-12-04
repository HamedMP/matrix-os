import { useState } from "react";
import { useAuth } from "@clerk/clerk-expo";
import { useQueryClient } from "@tanstack/react-query";
import { matrixComputerAvailabilityLabel, type MatrixComputer } from "@matrix-os/contracts";

import { useGateway } from "@/app/_layout";
import { SettingsCardStack, SettingsPage, SettingsRow } from "@/components/settings/SettingsSurface";
import { Spacer, Text } from "@/components/ui";
import { useComputers } from "@/lib/queries/use-computers";
import { mobileQueryKeys } from "@/lib/requests";
import { parseHostedGatewayUrl, saveSelectedHostedComputer } from "@/lib/storage";

function isCurrentComputer(gatewayUrl: string | undefined, computer: MatrixComputer): boolean {
  const route = gatewayUrl ? parseHostedGatewayUrl(gatewayUrl) : null;
  if (!route || route.runtimeSlot !== computer.runtimeSlot) return false;
  return route.handle === null || route.handle === computer.handle;
}

/** Lists the owner's computers, connected servers included, and opens one on this phone (spec 2707 G3). */
export default function ComputersSettingsScreen() {
  const { userId } = useAuth();
  const queryClient = useQueryClient();
  const { gateway, setGateway } = useGateway();
  const computers = useComputers();
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function open(computer: MatrixComputer) {
    setOpening(computer.runtimeSlot);
    setError(null);
    try {
      setGateway(await saveSelectedHostedComputer(computer));
      await queryClient.invalidateQueries({ queryKey: mobileQueryKeys.activeComputer(userId ?? "signed-out") });
    } catch (err: unknown) {
      console.warn("[mobile] opening a computer failed", err instanceof Error ? err.name : "unknown");
      setError("Could not open this computer. Try again.");
    } finally {
      setOpening(null);
    }
  }

  const items = computers.data?.items ?? [];
  return (
    <SettingsPage>
      <SettingsCardStack>
        {items.map((computer) => {
          const current = isCurrentComputer(gateway?.url, computer);
          const status = current ? "Current" : matrixComputerAvailabilityLabel(computer);
          const canOpen = !current && computer.availability === "available" && opening === null;
          return (
            <SettingsRow
              key={`${computer.handle}:${computer.runtimeSlot}`}
              card
              title={computer.label}
              detail={`${opening === computer.runtimeSlot ? "Opening…" : status} · ${computer.handle}`}
              onPress={canOpen ? () => void open(computer) : undefined}
            />
          );
        })}
      </SettingsCardStack>
      {computers.isPending ? <Text size="muted" tone="subtle">Loading…</Text> : null}
      {computers.isError ? <Text size="muted" tone="subtle">Computers could not be loaded.</Text> : null}
      {error ? <Text size="muted" tone="subtle">{error}</Text> : null}
      <Spacer size="md" />
      <Text size="muted" tone="subtle">
        To add your own server, run the Matrix installer on it with --connect.
      </Text>
    </SettingsPage>
  );
}
