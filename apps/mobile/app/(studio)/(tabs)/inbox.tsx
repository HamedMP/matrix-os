import { ComingSoonTab } from "@/components/studio/ComingSoonTab";

export default function InboxTab() {
  return (
    <ComingSoonTab
      title="Inbox"
      description="Approvals, questions and failed runs from every computer will collect here. Until then, agents waiting on you are in Agents."
      fallbackLabel="Open Agents"
      fallbackHref="/agents"
    />
  );
}
