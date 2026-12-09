import { useState } from "react";
import { defaultIdentity, type StudioComputer } from "@/platform/computers";
import { useComputersStore } from "@/platform/use-computers";
import { Button, COMPUTER_COLORS, ComputerMark, cx, Dialog, Input, type ComputerIdentity } from "@matrix-os/studio-ui";
import { PICKER_EMOJI, setIdentity } from "./identity";

/** Section 89 "Icon and color" (`3435:237701`): an emoji and one of eight colours for a computer. */
export function IdentityDialog({ computer, onClose }: { computer: StudioComputer; onClose(): void }) {
  const [identity, setLocal] = useState<ComputerIdentity>(computer.identity);
  const index = useComputersStore.getState().computers.findIndex((candidate) => candidate.slot === computer.slot);
  const auto = defaultIdentity(computer.slot, Math.max(0, index));
  const save = (next: ComputerIdentity | null) => {
    setIdentity(computer.slot, next, auto);
    onClose();
  };
  return (
    <Dialog open onClose={onClose} width={296} title="Icon and color"
      footer={<div className="flex w-full items-center"><Button variant="ghost" className="mr-auto" onClick={() => save(null)}>Auto</Button><Button variant="primary" onClick={() => save(identity)}>Done</Button></div>}>
      <div className="flex items-center gap-2.5">
        <ComputerMark identity={identity} size="lg" />
        <Input aria-label="Computer name" value={computer.label} readOnly className="flex-1" title="Renaming isn't available yet" />
      </div>
      <span className="type-small mt-3.5 block text-text-muted">Color</span>
      <div role="radiogroup" aria-label="Color" className="mt-2 flex gap-[9px]">
        {COMPUTER_COLORS.map((color) => (
          <button key={color} type="button" role="radio" aria-checked={identity.color === color} aria-label={color} onClick={() => setLocal({ ...identity, color })}
            className={cx("size-[22px] rounded-full", identity.color === color && "ring-2 ring-text-primary ring-offset-2 ring-offset-surface-raised")} style={{ background: `var(--computer-${color})` }} />
        ))}
      </div>
      <div role="radiogroup" aria-label="Emoji" className="mt-4 grid grid-cols-8 gap-1">
        {PICKER_EMOJI.map((emoji) => (
          <button key={emoji} type="button" role="radio" aria-checked={identity.emoji === emoji} aria-label={emoji} onClick={() => setLocal({ ...identity, emoji })}
            className={cx("flex size-[30px] items-center justify-center rounded-md text-[17px] hover:bg-sidebar-hover", identity.emoji === emoji && "border")}
            style={identity.emoji === emoji ? { borderColor: `var(--computer-${identity.color})`, background: `var(--computer-tint-${identity.color})` } : undefined}>
            {emoji}
          </button>
        ))}
      </div>
    </Dialog>
  );
}
