import { StudioScreen } from "@/components/studio/StudioScreen";
import { useStudioComputers } from "@/lib/studio/use-studio-computers";

export default function StudioTab() {
  const data = useStudioComputers();
  return <StudioScreen data={data} />;
}
