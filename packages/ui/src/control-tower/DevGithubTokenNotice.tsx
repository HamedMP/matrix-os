"use client";

import { useState } from "react";
import { KeyRound } from "lucide-react";
import { FactoryDevGithubTokenSchema } from "@matrix-os/contracts/factory/client";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { tone } from "./style.js";

/**
 * Local test mode, owner only: local employees need a GitHub token for one test
 * repo. The token is sent once to the owner route and never shown again.
 */
export function DevGithubTokenNotice({ onSave }: { onSave(token: string): Promise<boolean> }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = FactoryDevGithubTokenSchema.safeParse(token);
    if (!parsed.success) {
      setError("This does not look like a GitHub token. Paste a fine-grained token (github_pat_…).");
      return;
    }
    setError(undefined);
    setSaving(true);
    try {
      if (await onSave(parsed.data)) setToken("");
    } finally {
      setSaving(false);
    }
  };

  return <section aria-label="GitHub token for local employees" data-slot="control-tower-dev-token"
    className="mx-4 mb-2 flex flex-col gap-2 rounded-xl border px-4 py-3" style={{ borderColor: "var(--matrix-border, var(--border))" }}>
    <div className="flex items-center gap-2">
      <KeyRound size={16} aria-hidden style={tone.secondary} />
      <p className="text-[13px] font-semibold" style={tone.primary}>Local employees need GitHub access</p>
    </div>
    <p className="text-[12.5px]" style={tone.secondary}>
      This computer runs in local test mode. Create a fine-grained GitHub token for one test repository (contents, pull requests and
      issues read and write), then paste it here. It is saved only on this computer.
    </p>
    <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => void submit(event)}>
      <Input label="Fine-grained token" id="control-tower-dev-github-token" type="password" autoComplete="off" spellCheck={false}
        value={token} onChange={(event) => setToken(event.target.value)} error={error} className="min-w-[240px] flex-1" />
      <Button type="submit" size="sm" disabled={saving || !token}>Save token</Button>
    </form>
  </section>;
}
