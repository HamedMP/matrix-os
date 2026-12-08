import { RabbitsScreen } from "@/components/rabbits/RabbitsScreen";
import { useRabbits } from "@/lib/rabbits/use-rabbits";
import { useStudioComputers } from "@/lib/studio/use-studio-computers";

export default function RabbitsTab() {
  const { computers } = useStudioComputers();
  const data = useRabbits(computers);
  return <RabbitsScreen data={data} />;
}
