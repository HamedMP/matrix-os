import { ComingSoonTab } from "@/components/studio/ComingSoonTab";

export default function RabbitsTab() {
  return (
    <ComingSoonTab
      title="Rabbits"
      description="Your rabbits, their needs and hatching will live here."
      fallbackLabel="Open Agents"
      fallbackHref="/agents"
    />
  );
}
