import { StateMessage } from "@mos/ui/components/state-message";
import { LoaderCircle } from "lucide-react";

export const LoadingState = ({ title = "Loading…" }: { readonly title?: string }) => (
  <div className="grid h-full place-items-center">
    <StateMessage
      tone="working"
      icon={<LoaderCircle className="animate-spin motion-reduce:animate-none" />}
      title={title}
      body="Reading from this computer."
    />
  </div>
);
