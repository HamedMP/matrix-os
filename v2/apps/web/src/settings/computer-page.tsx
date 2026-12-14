import type { Computer } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { SettingGroup, SettingRow, SettingSection } from "@mos/ui/components/setting-row";
import { StatusDot } from "@mos/ui/components/status";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";

import { computerIcon, computerStatus, connectionLabel } from "../labels";
import { ComputerIdentity } from "./computer-identity";
import { PageLayout } from "./page-layout";
import { settingAnchor } from "./pages";

const reachabilityLabel = {
  online: "Online",
  connecting: "Connecting",
  retrying: "Retrying",
  offline: "Offline",
} as const;

const connectionDescription: Record<Computer["connection"], string> = {
  local: "Runs on the computer this app is open on.",
  ssh: "Reached over SSH from your other computers.",
  cloud: "A Matrix cloud computer.",
  relay: "Reached through the Matrix relay.",
};

export const ComputerPage = ({ computer }: { readonly computer: Computer }) => (
  <PageLayout
    title={computer.name}
    icon={computerIcon(computer)}
    description={[
      reachabilityLabel[computer.reachability],
      connectionLabel(computer),
      ...(computer.isThisComputer ? ["this computer"] : []),
    ].join(" · ")}
    actions={
      <Button
        variant="secondary"
        size="md"
        nativeButton={false}
        render={<Link to="/computers/$computerId" params={{ computerId: computer.id }} />}
      >
        <ArrowUpRight />
        Open overview
      </Button>
    }
  >
    <ComputerIdentity key={computer.id} computer={computer} />
    <SettingSection title="Connection">
      <SettingGroup>
        <SettingRow
          id={settingAnchor("computer", "connection")}
          title="Connection"
          description={connectionDescription[computer.connection]}
          control={<span className="text-body text-muted-foreground">{connectionLabel(computer)}</span>}
        />
        <SettingRow
          id={settingAnchor("computer", "status")}
          title="Status"
          description="Whether Matrix can reach it right now."
          control={
            <span className="flex items-center gap-1.5 text-body text-muted-foreground">
              <StatusDot status={computerStatus(computer)} />
              {reachabilityLabel[computer.reachability]}
            </span>
          }
        />
      </SettingGroup>
    </SettingSection>
  </PageLayout>
);
