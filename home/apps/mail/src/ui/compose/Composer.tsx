/**
 * The docked Mail composer can move into a dialog. Its body and tracked
 * changes survive the move.
 */
import { useMemo, useState } from "react";
import { Maximize2 } from "lucide-react";
import { Dialog } from "../../../../_shared/office-ui";
import { ComposeForm, titleFor } from "./ComposeForm";
import { hostComposeBridge, type ComposerProps } from "./composer-props";
import "./compose.css";

export type { ComposeBridge, ComposerProps } from "./composer-props";

export function Composer(props: ComposerProps) {
  const [popped, setPopped] = useState(false);
  const bridge = useMemo(() => props.bridge ?? hostComposeBridge(), [props.bridge]);
  const form = <ComposeForm {...props} bridge={bridge} popped={popped} onTogglePop={() => setPopped((value) => !value)} />;
  if (!popped) return form;
  const title = titleFor(props.draft.kind);
  return (
    <>
      <div className="mail-compose-placeholder" role="status">
        <span>{title} is open in a window.</span>
        <button type="button" className="oui-button oui-button--ghost" onClick={() => setPopped(false)}>
          <Maximize2 size={14} aria-hidden="true" /> Dock
        </button>
      </div>
      <Dialog open onClose={() => setPopped(false)} title={title} size="lg" showClose={false} dismissOnBackdrop={false} className="mail-compose-dialog">
        {form}
      </Dialog>
    </>
  );
}

export default Composer;
