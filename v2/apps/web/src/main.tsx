import "@mos/ui/styles.css";

import { createSimulatedClient, simulatedWorlds } from "@mos/client/simulated";
import { TooltipProvider } from "@mos/ui/components/tooltip";
import { RouterProvider } from "@tanstack/react-router";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";

import { selectedWorldName } from "./dev/world";
import { router } from "./router";
import { followTheme } from "./theme";
import { ClientProvider } from "./world";

followTheme();

const TokenTuner = import.meta.env.DEV ? lazy(() => import("./dev/token-tuner")) : null;

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");

createRoot(root).render(
  <StrictMode>
    <ClientProvider client={createSimulatedClient(simulatedWorlds[selectedWorldName()])}>
      <TooltipProvider delay={400}>
        <RouterProvider router={router} />
        {TokenTuner ? (
          <Suspense>
            <TokenTuner />
          </Suspense>
        ) : null}
      </TooltipProvider>
    </ClientProvider>
  </StrictMode>,
);
