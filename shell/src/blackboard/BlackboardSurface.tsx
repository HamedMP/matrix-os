"use client";

/**
 * The blackboard as the third Web OS view (spec 2797). Rendered by ShellHome in
 * place of Desktop while the mode is "blackboard" and the gateway gate is open.
 * The system bar (Settings and the view switch) is always on screen.
 */
import { Blackboard } from "./Blackboard";
import { SystemBar } from "./SystemBar";

export function BlackboardSurface({ gatewayUrl }: { gatewayUrl: string }) {
  // The gateway already decided this owner may use the blackboard, so no client flag is needed here.
  return <Blackboard gatewayUrl={gatewayUrl} chrome={<SystemBar />} />;
}
