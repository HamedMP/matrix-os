import { bindComputeNodesClient } from "@matrix-os/ui/compute-onboarding";
import { bindSetupImportClient } from "@matrix-os/ui/setup-import";
import { matrixClientFor } from "../../lib/matrix-client";
import { useConnection } from "../../stores/connection";

/**
 * Spec 2798 on Electron Desktop: section 87 talks to the connected computer's `computeNodes.*` and
 * `setupImport.*` operations; with no connection every call is unavailable (never fixture data).
 */
bindComputeNodesClient(() => {
  const api = useConnection.getState().api;
  return api ? matrixClientFor(api).computeNodes : null;
});
bindSetupImportClient(() => {
  const api = useConnection.getState().api;
  return api ? matrixClientFor(api).setupImport : null;
});
