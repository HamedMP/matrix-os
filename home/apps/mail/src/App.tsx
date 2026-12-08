import { Mail } from "lucide-react";
import { AppFrame, EmptyState, ToastProvider, useOfficeHomeFlag, type OfficeHomeBridge } from "../../_shared/office-ui";
import { MailRoot } from "./ui/MailRoot";

export default function App() {
  const bridge = typeof window === "undefined" ? undefined : window.MatrixOS as OfficeHomeBridge | undefined;
  const enabled = useOfficeHomeFlag(bridge);
  if (enabled === true) return <ToastProvider><MailRoot /></ToastProvider>;
  return (
    <AppFrame title="Mail" titleIcon={<Mail size={18} />}>
      <EmptyState icon={<Mail />} headline="Mail is coming soon" description="Mail is not turned on for your Matrix yet." />
    </AppFrame>
  );
}
