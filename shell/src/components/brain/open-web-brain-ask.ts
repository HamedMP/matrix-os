import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { brainAskTabRef, BRAIN_BUILTIN_PATH } from "@matrix-os/ui/brain-studio";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useWebStudioShell } from "@/stores/studio/studio-shell";
import { rememberWebBuiltinRef } from "../studio/web-studio-model";

/** Called by the current authenticated view host after validating its captured owner. */
export function openWebBrainAsk(): boolean {
  rememberWebBuiltinRef(brainAskTabRef(STUDIO_LOCAL_COMPUTER_ID));
  useWindowManager.getState().openWindow("Brain", BRAIN_BUILTIN_PATH, 0);
  useWebStudioShell.getState().setView("studio");
  return true;
}
