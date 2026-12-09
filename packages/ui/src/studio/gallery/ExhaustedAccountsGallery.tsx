import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../Button.js";
import { NoAccountsDialog, type NoAccountsOption } from "../../ai-accounts/NoAccountsDialog.js";
import { AccountPoolGallery } from "./AccountPoolGallery.js";

const options: readonly NoAccountsOption[] = [
  { id: "handoff", title: "Switch to Codex on your ChatGPT plan", detail: "Hand off with a summary of this session.", hint: "61% used", targetHarness: "codex" },
  { id: "matrix_credit", title: "Use Matrix AI credit · DeepSeek V4.1 Flash", detail: "Continue this session with Matrix AI credit.", hint: "$7.40 left" },
  { id: "wait", title: "Wait for the reset", detail: "Continue automatically when the limit resets.", hint: "1h 12m" },
];

export function ExhaustedAccountsGallery() {
  const [view, setView] = useState<"preview" | "dialog" | "accounts">("preview");
  const navigation = useRef<HTMLButtonElement>(null);
  const interacted = useRef(false);
  useLayoutEffect(() => {
    if (interacted.current && view !== "dialog") navigation.current?.focus();
  }, [view]);
  return <section aria-label="5.6b No accounts left">
    {view === "accounts" ? <>
      <Button ref={navigation} tone="studio" variant="ghost" onClick={() => setView("preview")}>Back</Button>
      <AccountPoolGallery />
    </> : <Button ref={navigation} tone="studio" variant="outline" onClick={() => {
      interacted.current = true;
      setView("dialog");
    }}>Preview no accounts left</Button>}
    {view === "dialog" && <NoAccountsDialog harnessLabel="Claude" sessionLabel="release-notes" exhaustedAccounts={["Personal", "Team"]} options={options}
      onContinue={() => setView("preview")} onKeepPaused={() => setView("preview")} onAddAccount={() => setView("accounts")} />}
  </section>;
}
