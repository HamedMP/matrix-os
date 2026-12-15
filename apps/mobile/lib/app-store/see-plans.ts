import { forgetJourneyConnectable } from "@/lib/journey-cache";
import { showGateFromRoot, type RootNavigation } from "@/lib/root-navigation";

/**
 * Billing's See plans (7.3b): the startup gate in place of the shell, opened on
 * the plans. The computer was ready when last seen, and that memory would send
 * the owner straight back to the shell, so it goes first.
 */
export async function showPlansFromBilling(navigation: RootNavigation, userId: string | null | undefined): Promise<void> {
  if (userId) await forgetJourneyConnectable(userId);
  showGateFromRoot(navigation, { plans: "open" });
}
