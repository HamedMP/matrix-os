import { StoreHomeScreen } from "@/components/store/StoreHomeScreen";
import { useHomeComputer } from "@/lib/studio/home-computer";

/** More → Store (M9.1): the Store of the owner's primary computer. */
export default function StoreRoute() {
  const home = useHomeComputer();
  return <StoreHomeScreen computerId={home?.id ?? null} computerLabel={home?.label ?? "your computer"} />;
}
