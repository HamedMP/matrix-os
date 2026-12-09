import { useLocalSearchParams } from "expo-router";

import { MEmptyState } from "@/components/m/EmptyState";
import { StoreListingScreen } from "@/components/store/StoreListingScreen";
import { useStudioComputers } from "@/lib/studio/use-studio-computers";

const COMPUTER_ID = /^[a-z0-9][a-z0-9-]{0,62}:[A-Za-z0-9_-]{1,64}$/;
const LISTING_ID = /^[A-Za-z0-9_.:-]{1,200}$/;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default function StoreListingRoute() {
  const params = useLocalSearchParams<{ computer?: string | string[]; id?: string | string[] }>();
  const computerId = first(params.computer) ?? "";
  const listingId = first(params.id) ?? "";
  const { computers } = useStudioComputers();
  if (!COMPUTER_ID.test(computerId) || !LISTING_ID.test(listingId)) {
    return <MEmptyState testID="store-link-invalid" title="This Store link isn't valid" description="Open the app from the Store." />;
  }
  const label = computers.find((computer) => computer.id === computerId)?.label ?? "your computer";
  return <StoreListingScreen computerId={computerId} listingId={listingId} computerLabel={label} />;
}
