import type { BlackboardStatusState } from "@matrix-os/brand/themes/blackboard/index";
import { StatusSchema } from "../manifests/data.js";

/** One of the five fixed status states; anything else is idle. */
export function statusOf(value: unknown): BlackboardStatusState {
  const parsed = StatusSchema.safeParse(value);
  return parsed.success ? parsed.data : "idle";
}
