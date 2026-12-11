import { ComingSoonTab } from "@/components/studio/ComingSoonTab";

export default function BrainTab() {
  return (
    <ComingSoonTab
      title="Brain"
      description="Ask your brain, capture notes and open your personal apps here."
      fallbackLabel="Open Chats"
      fallbackHref="/(drawer)"
    />
  );
}
