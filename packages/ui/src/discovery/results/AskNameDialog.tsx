import { useState } from "react";
import { NAME_REVEAL_REASON_MAX } from "@matrix-os/contracts/discovery";
import { DiscoverDialog as Dialog } from "../primitives/DiscoverDialog.js";
import { DialogFooter } from "../../DialogFooter.js";
import { DialogTitle } from "../../DialogTitle.js";

/** 78.7b: the reason is shown to the people asked. Their answer is theirs; a No needs no reason. */
export function AskNameDialog({ statement, busy, onCancel, onAsk }: { statement: string; busy: boolean; onCancel: () => void; onAsk: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <Dialog open onClose={onCancel} aria-label="Ask to show name" className="mdisc-dialog">
      <form onSubmit={(e) => { e.preventDefault(); if (reason.trim()) onAsk(reason.trim()); }}>
        <DialogTitle>Ask to show name</DialogTitle>
        <p className="mdisc-muted">Everyone quoted on “{statement}” gets your request in Matrix or by email. They can say no without a reason, and you will not see why.</p>
        <label className="mdisc-field"><span>Why do you want to know who said this?</span>
          <textarea rows={3} value={reason} maxLength={NAME_REVEAL_REASON_MAX} onChange={(e) => setReason(e.target.value)} placeholder="To follow up on the approval rule with them" />
          <small className="mdisc-muted">{reason.length} / {NAME_REVEAL_REASON_MAX}</small>
        </label>
        <DialogFooter>
          <button type="button" className="mdisc-button" onClick={onCancel}>Cancel</button>
          <button type="submit" className="mdisc-button mdisc-button-dark" disabled={busy || !reason.trim()}>Send request</button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
