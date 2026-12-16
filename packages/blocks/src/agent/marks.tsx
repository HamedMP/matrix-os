/** Small status and provider marks shared by the agent and work blocks. */
import type { BlackboardStatusState } from "@matrix-os/brand/themes/blackboard/index";
import { colorFor, initial } from "../values.js";

/** A status dot in the owner's colour for that state. */
export function Dot({ status }: { status: BlackboardStatusState }) {
  return <span aria-hidden style={{ width: 8, height: 8, flex: "none", borderRadius: 4, background: `var(--status-${status})` }} />;
}

/** The provider's initial on a small square, in a colour stable for that provider. */
export function ProviderMark({ provider, size = 16 }: { provider: string; size?: number }) {
  if (!provider) return null;
  return (
    <span aria-hidden style={{ width: size, height: size, flex: "none", borderRadius: 4, background: colorFor(provider), color: "var(--bg)", display: "grid", placeItems: "center", fontSize: size * 0.6 }}>
      {initial(provider)}
    </span>
  );
}
