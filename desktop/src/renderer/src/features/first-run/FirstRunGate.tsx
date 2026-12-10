import { useEffect, useState } from "react";
import { MatrixBootScreen } from "@matrix-os/brand";
import SignIn from "../signin/SignIn";
import { AddSshServer } from "./AddSshServer";
import { useStudioRootAttributes } from "@matrix-os/ui/studio";
import { useDesktopStudioFlags } from "../studio/use-desktop-studio-flags";
import { useDesktopStudioMaterial } from "../window/use-native-window-appearance";
import { useFirstRun } from "./first-run-store";
import { SignedOutStudio } from "./SignedOutStudio";
import { Welcome } from "./Welcome";
import { SignInLater } from "./SignInLater";
import { useStudioShell } from "../../stores/studio/studio-shell";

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
  const [view, setView] = useState<"auto" | "sign-in" | "sign-up">("auto");
  const [sshOpen, setSshOpen] = useState(false);

  useEffect(() => { void useFirstRun.getState().load(); }, []);
  // Welcome, Add SSH and Sign in later use the Studio tokens, which are scoped to [data-studio-v2].
  useStudioRootAttributes(flags.firstRun === true, undefined, useDesktopStudioMaterial());

  // Approval flips the app to signed-in and unmounts this gate before SignInLater can call onSignedIn, so
  // Studio is chosen when sign-in starts; the signed-in shell's prefs load keeps that choice.
  const startSignIn = (intent: "sign-in" | "sign-up") => {
    useStudioShell.getState().setView("studio");
    setView(intent);
  };

  if (flags.firstRun === null || (flags.firstRun === true && !hydrated)) return <MatrixBootScreen label="Starting Matrix" />;
  if (flags.firstRun !== true) return <SignIn />;
  const ssh = sshOpen ? <AddSshServer onClose={() => setSshOpen(false)} onAdded={() => choose("ssh")} /> : null;
  // Sign in later (Figma 3a.7/3a.8) is a dialog over the current screen, so signed-out Studio and its open
  // terminals stay mounted. After approval the app renders the signed-in shell; open it in Studio.
  const signIn = view === "sign-in" || view === "sign-up"
    ? <SignInLater intent={view} onCancel={() => setView("auto")} onSignedIn={() => useStudioShell.getState().setView("studio")} />
    : null;
  if (!firstRun.completed) {
    return (
      <>
        <Welcome
          platform={typeof navigator === "undefined" ? "" : navigator.platform}
          onUseThisMac={() => choose("this-mac")}
          onAddSsh={() => setSshOpen(true)}
          onGetMatrixComputer={() => { choose("matrix"); startSignIn("sign-up"); }}
          onSignIn={() => startSignIn("sign-in")}
        />
        {ssh}
        {signIn}
      </>
    );
  }
  return (
    <>
      <SignedOutStudio onSignIn={() => startSignIn("sign-in")} onAddSsh={() => setSshOpen(true)} />
      {ssh}
      {signIn}
    </>
  );
}
