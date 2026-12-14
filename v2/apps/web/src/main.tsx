import "@mos/ui/styles.css";

import { createSimulatedClient } from "@mos/client/simulated";
import { TooltipProvider } from "@mos/ui/components/tooltip";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { trackInputModality } from "./input-modality";
import { Notifications } from "./notifications/notifications";
import { router } from "./router";
import { QuitHint } from "./shell/quit-hint";
import { followTheme } from "./theme";
import { ClientProvider } from "./world";

followTheme();
trackInputModality();

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");

createRoot(root).render(
  <StrictMode>
    <ClientProvider client={createSimulatedClient()}>
      <TooltipProvider delay={400}>
        <RouterProvider router={router} />
        <QuitHint />
        <Notifications />
      </TooltipProvider>
    </ClientProvider>
  </StrictMode>,
);
