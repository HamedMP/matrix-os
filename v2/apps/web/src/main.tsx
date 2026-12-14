import "@mos/ui/styles.css";

import { hostComputers, withComputers } from "@mos/client";
import { createSimulatedClient } from "@mos/client/simulated";
import { TooltipProvider } from "@mos/ui/components/tooltip";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { ChatKeys } from "./chat/keys";
import { withChats } from "./chat/world";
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
    <ClientProvider client={withComputers(withChats(createSimulatedClient()), hostComputers())}>
      <TooltipProvider delay={400}>
        <RouterProvider router={router} />
        <QuitHint />
        <Notifications />
        <ChatKeys />
      </TooltipProvider>
    </ClientProvider>
  </StrictMode>,
);
