import { spaceName, type ComputersState } from "@mos/client";
import type { LiveWorld } from "@mos/contracts";
import { Card } from "@mos/ui/components/card";
import { Layers } from "lucide-react";

import { Quiet, ResourceRow } from "../library/place-lists";
import { peerComputers } from "./live-machines";

export const PeerSpaces = ({ state, world }: { readonly state: ComputersState; readonly world: LiveWorld }) => {
  const peers = peerComputers(state, world);
  return peers.map((peer) => (
    <Card key={peer.alias} title={peer.computer?.name ?? peer.alias}>
      {peer.computer ? (
        peer.spaces.length === 0 ? (
          <Quiet>No live Spaces on this computer.</Quiet>
        ) : (
          peer.spaces.map((ref) => (
            <ResourceRow
              key={ref.id}
              icon={<Layers />}
              label={spaceName(ref.space)}
              detail={ref.space.folder ?? peer.alias}
              link={{ to: "/spaces/$spaceId", params: { spaceId: ref.id } }}
            />
          ))
        )
      ) : (
        <Quiet>
          {peer.state === "unreachable"
            ? "This computer is offline."
            : peer.state === "needs_login"
              ? "Sign in on this computer to reconnect."
              : peer.state === "connecting"
                ? "Connecting…"
                : "Connect this computer in Matrix to see its Spaces."}
        </Quiet>
      )}
    </Card>
  ));
};
