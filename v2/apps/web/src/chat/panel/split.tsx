import { SplitDivider } from "@mos/ui/components/split-divider";
import { useState, type ReactNode } from "react";

import { setRatio, usePanel, usePanelLayout } from "./state";

const percent = (value: number) => `${value * 100}%`;
const limits = { min: 0.2, max: 0.8 } as const;

type ChatSplitProps = { readonly chatId: string; readonly main: ReactNode; readonly panel: ReactNode };

export const ChatSplit = ({ chatId, main, panel }: ChatSplitProps) => {
  const state = usePanel(chatId);
  const layout = usePanelLayout();
  const [preview, setPreview] = useState<number | null>(null);
  const across = layout.dock === "right";
  const share = preview ?? layout.ratio[layout.dock];
  const split = state.open && !state.maximized ? 1 - share : state.open ? 0 : 1;
  const mainFrame = across
    ? { left: 0, top: 0, width: percent(split), height: "100%" }
    : { left: 0, top: 0, width: "100%", height: percent(split) };
  const panelFrame = across
    ? { left: percent(split), top: 0, width: percent(1 - split), height: "100%" }
    : { left: 0, top: percent(split), width: "100%", height: percent(1 - split) };
  return (
    <div className="relative min-h-0 flex-1" data-resizing={preview === null ? undefined : ""}>
      <div className="absolute flex min-h-0 flex-col" style={mainFrame} hidden={split === 0}>
        {main}
      </div>
      {state.open ? (
        <div
          className={
            across ? "absolute flex min-h-0 border-l border-border" : "absolute flex min-h-0 border-t border-border"
          }
          style={panelFrame}
        >
          {panel}
        </div>
      ) : null}
      {state.open && !state.maximized ? (
        <SplitDivider
          label={across ? "Resize the side panel" : "Resize the bottom panel"}
          direction={across ? "right" : "down"}
          ratio={split}
          span={1}
          min={limits.min}
          max={limits.max}
          style={
            across ? { left: percent(split), top: 0, height: "100%" } : { top: percent(split), left: 0, width: "100%" }
          }
          onPreview={(ratio) => setPreview(1 - ratio)}
          onCommit={(ratio) => {
            setPreview(null);
            setRatio(layout.dock, Math.min(limits.max, Math.max(limits.min, 1 - ratio)));
          }}
        />
      ) : null}
    </div>
  );
};
