"use client";

import { bindComputeNodesClient } from "@matrix-os/ui/compute-onboarding";
import { bindSetupImportClient } from "@matrix-os/ui/setup-import";
import { getShellMatrixClient } from "@/lib/matrix-client";

/**
 * Spec 2798 on Web Studio, Web Desktop and Web Canvas: section 87 talks to this gateway's
 * `computeNodes.*` and `setupImport.*` operations (same-origin session), never the fixture.
 */
bindComputeNodesClient(() => getShellMatrixClient().computeNodes);
bindSetupImportClient(() => getShellMatrixClient().setupImport);
