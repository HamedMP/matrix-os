import { useState } from "react";
import { Button, Dialog, Field, Select, type SelectOption } from "@matrix-os/studio-ui";
import { notify } from "@/platform/notifications";
import { useProviderMutation } from "./data/mutate";
import type { ProviderView } from "./data/use-providers";

type Method = "oauth" | "terminal" | "api_key";
const METHOD_LABEL: Record<Method, string> = { oauth: "Sign in with your plan", terminal: "Sign in in a terminal", api_key: "API key" };

/**
 * Add account: pick the harness and how to sign in. Starts a provider login attempt
 * (`start_login`); the attempt opens its terminal or browser step. Accounts are per computer.
 */
export function AddAccountDialog({ open, onClose, view, harness }: { open: boolean; onClose(): void; view: ProviderView; harness?: string }) {
  const mutate = useProviderMutation();
  const rows = view.routes.filter((row) => row.instanceId);
  const [picked, setPicked] = useState<string | null>(null);
  const instanceId = picked ?? rows.find((row) => row.harness === harness)?.instanceId ?? rows[0]?.instanceId ?? "";
  const instance = view.snapshot?.harnesses.find((candidate) => candidate.id === instanceId);
  const methods: Method[] = instance?.loginMethods.length ? [...instance.loginMethods] : ["oauth", "terminal", "api_key"];
  const [methodPick, setMethodPick] = useState<Method | null>(null);
  const method = methodPick && methods.includes(methodPick) ? methodPick : (instance?.recommendedLoginMethod ?? methods[0]!);
  const [busy, setBusy] = useState(false);

  const harnessOptions: SelectOption<string>[] = rows.map((row) => ({ value: row.instanceId!, label: row.name }));
  const methodOptions: SelectOption<Method>[] = methods.map((value) => ({ value, label: METHOD_LABEL[value] }));

  const submit = async () => {
    if (view.fixture) {
      notify({ tone: "info", title: "Sign-in started", body: "Design fixture: no account was added." });
      onClose();
      return;
    }
    setBusy(true);
    const ok = await mutate({ type: "start_login", harnessInstanceId: instanceId, accountId: null, method });
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add account"
      description="Accounts belong to this computer. Add as many per harness as you like."
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!instanceId} onClick={() => void submit()}>Continue</Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        <Field label="Harness">
          {() => <Select label="Harness" value={instanceId} options={harnessOptions} onChange={(value) => { setPicked(value); setMethodPick(null); }} className="w-full justify-between" />}
        </Field>
        <Field label="How" hint={method === "api_key" ? "Pay as you go. Can be an auto-switch target." : "Your plan's limits apply. Never switched to automatically."}>
          {() => <Select label="How" value={method} options={methodOptions} onChange={(value) => setMethodPick(value as Method)} className="w-full justify-between" />}
        </Field>
      </div>
    </Dialog>
  );
}
