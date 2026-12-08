import { Mail } from "lucide-react";
import { useSyncExternalStore } from "react";
import { AppFrame, EmptyState, ToastProvider } from "../../_shared/office-ui";
import { MailRoot } from "./ui/MailRoot";

type OfficeFlagBridge = {
  features?: { office_v2?: boolean | null };
  onFeaturesChange?: (listener: () => void) => () => void;
};

function bridge(): OfficeFlagBridge | undefined {
  return typeof window === "undefined" ? undefined : window.MatrixOS as OfficeFlagBridge | undefined;
}

function subscribe(listener: () => void): () => void {
  return bridge()?.onFeaturesChange?.(listener) ?? (() => undefined);
}

// swarm-stub: MatrixOS.features from WS-2. The snapshot represents both Studio flags.
const readFlag = () => bridge()?.features?.office_v2 === true;

export default function App() {
  const enabled = useSyncExternalStore(subscribe, readFlag, () => false);
  if (enabled) return <ToastProvider><MailRoot /></ToastProvider>;
  return (
    <AppFrame title="Mail" titleIcon={<Mail size={18} />}>
      <EmptyState icon={<Mail />} headline="Mail is coming soon" description="Mail is not turned on for your Matrix yet." />
    </AppFrame>
  );
}
