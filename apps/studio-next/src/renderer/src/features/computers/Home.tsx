import { ComputersPage } from "./ComputersPage";
import { SshDialogSlot } from "./SshDialog";

/** Main area while the Computers destination is active and no tab is open (3f.2). */
export function ComputersHome() {
  return (
    <>
      <ComputersPage />
      <SshDialogSlot />
    </>
  );
}
