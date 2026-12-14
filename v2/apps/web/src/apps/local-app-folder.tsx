import type { AppsPort } from "@mos/client";
import type { ComputerId } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { Kbd } from "@mos/ui/components/kbd";
import { TextField } from "@mos/ui/components/text-field";
import { useState } from "react";

import { appErrorCopy } from "./app-presentation";

export const LocalAppFolder = ({
  apps,
  computerId,
  onClose,
}: {
  readonly apps: AppsPort;
  readonly computerId: ComputerId;
  readonly onClose: () => void;
}) => {
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const add = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await apps.installFolder({ computerId, path: path.trim() });
      if (result.ok) onClose();
      else setError(appErrorCopy(result.error));
    } catch (reason) {
      console.error("apps: could not add folder", reason);
      setError(appErrorCopy("failed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      aria-label="Add app folder"
      className="space-y-3 rounded-xl border border-border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <TextField
        autoFocus
        label="App folder"
        placeholder="~/apps/my-app"
        value={path}
        maxLength={4096}
        onValueChange={setPath}
      />
      <p className="text-small text-muted-foreground">
        Choose a folder in your home directory containing an index.html with inline styles and scripts.
      </p>
      {error ? (
        <p role="alert" className="text-small text-status-failed-text">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" disabled={busy} onClick={onClose}>
          Cancel <Kbd>Esc</Kbd>
        </Button>
        <Button type="submit" variant="primary" disabled={!path.trim() || busy}>
          {busy ? "Adding…" : "Add app folder"} <Kbd>↵</Kbd>
        </Button>
      </div>
    </form>
  );
};
