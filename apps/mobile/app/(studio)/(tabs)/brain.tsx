import { BrainScreen } from "@/components/brain/BrainScreen";
import { useStudioComputers } from "@/lib/studio/use-studio-computers";

/** Brain lives on the primary computer (one per owner); the first online computer stands in otherwise. */
export default function BrainTab() {
  const { computers } = useStudioComputers();
  const online = computers.filter((computer) => computer.availability === "available");
  const home = online.find((computer) => computer.slot === "primary") ?? online[0] ?? null;
  return <BrainScreen computerId={home?.id ?? null} computerLabel={home?.label ?? "your computer"} />;
}
