import { useEffect, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { Button } from "@matrix-os/ui";
import { MatrixBootScreen } from "@matrix-os/brand";
import SignIn from "../signin/SignIn";
import { AddSshServer } from "./AddSshServer";
import { useDesktopStudioFlags } from "../studio/use-desktop-studio-flags";
import { useFirstRun } from "./first-run-store";
import { SignedOutStudio } from "./SignedOutStudio";
import { Welcome } from "./Welcome";

/**
 * Electron's signed-out entry (R31, R32). With `studio_v2_first_run` (and the Studio flags) on, a new
 * user picks where to run; This Mac and SSH need no account. Flags off, or unresolved after 4 s →
 * today's SignIn.
 */
export default function FirstRunGate() {
  const flags = useDesktopStudioFlags();
  const hydrated = useFirstRun((s) => s.hydrated);
  const firstRun = useFirstRun((s) => s.state);
  const choose = useFirstRun((s) => s.choose);
  const [view, setView] = useState<"auto" | "sign-in">("auto");
  const [sshOpen, setSshOpen] = useState(false);

  useEffect(() => { void useFirstRun.getState().load(); }, []);

  if (flags.firstRun === null || (flags.firstRun === true && !hydrated)) return <MatrixBootScreen label="Starting Matrix" />;
  if (flags.firstRun !== true) return <SignIn />;
  if (view === "sign-in") {
    return (
      <div className="relative flex flex-1 flex-col">
        <div className="st-root" style={{ position: "absolute", left: 12, top: 44, zIndex: 50 }}>
          <Button tone="studio" variant="ghost" size="sm" onClick={() => setView("auto")}><ChevronLeft aria-hidden />Back</Button>
        </div>
        <SignIn />
      </div>
    );
  }
  const ssh = sshOpen ? <AddSshServer onClose={() => setSshOpen(false)} onAdded={() => choose("ssh")} /> : null;
  if (!firstRun.completed) {
    return (
      <>
        <Welcome
          platform={typeof navigator === "undefined" ? "" : navigator.platform}
          onUseThisMac={() => choose("this-mac")}
          onAddSsh={() => setSshOpen(true)}
          onGetMatrixComputer={() => { choose("matrix"); setView("sign-in"); }}
          onSignIn={() => setView("sign-in")}
        />
        {ssh}
      </>
    );
  }
  return (
    <>
      <SignedOutStudio onSignIn={() => setView("sign-in")} onAddSsh={() => setSshOpen(true)} />
      {ssh}
    </>
  );
}
