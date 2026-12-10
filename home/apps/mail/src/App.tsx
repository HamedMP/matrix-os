import { Mail } from "lucide-react";
import { useState } from "react";
import type { MatrixOSBridge } from "../../_shared/matrix-os";
import { AppFrame, EmptyState, Spinner, ToastProvider, useOfficeHomeFlag, type OfficeHomeBridge } from "../../_shared/office-ui";
import { EmployeeInboxes } from "./ui/EmployeeInboxes";
import { MailRoot } from "./ui/MailRoot";

function hostBridge(): (OfficeHomeBridge & MatrixOSBridge) | undefined {
  return typeof window === "undefined" ? undefined : (window.MatrixOS as (MatrixOSBridge & OfficeHomeBridge) | undefined);
}

/**
 * Mail ships behind `studio_v2 && studio_v2_office` (spec 2788 §7). The
 * manifest cannot hide it (a hidden app loses its integrations) until the
 * launcher's `availability.flag` lands (WS-9 D-16), so the app gates itself.
 */
export default function App() {
  const [bridge] = useState(hostBridge);
  const flag = useOfficeHomeFlag(bridge);
  return (
    <ToastProvider>
      {flag === true ? (
        <EmployeeInboxes bridge={bridge}><MailRoot /></EmployeeInboxes>
      ) : (
        <AppFrame title="Mail" titleIcon={<Mail size={18} />}>
          {flag === null ? (
            <Spinner label="Starting Mail" />
          ) : (
            <EmptyState icon={<Mail />} headline="Mail is coming soon" description="Mail is not turned on for your Matrix yet." />
          )}
        </AppFrame>
      )}
    </ToastProvider>
  );
}
