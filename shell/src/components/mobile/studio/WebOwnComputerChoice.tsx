"use client";

import { OWN_COMPUTER_CHOICE } from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";

/**
 * M1.5 "Where should agents run?" (`3221:5714`) on Web Mobile, as Native draws it,
 * while the account has no computer. Own compute first: matrix-node on the
 * person's own computer; Add a computer opens pairing (M19).
 */
export function WebOwnComputerChoice({ onAddComputer }: { onAddComputer: () => void }) {
  const view = OWN_COMPUTER_CHOICE;
  return (
    <section data-testid="web-studio-empty" aria-labelledby="own-computer-title" className="flex flex-col gap-3 px-4 py-4">
      <div>
        <h2 id="own-computer-title" className="text-[22px] font-semibold leading-7">{view.title}</h2>
        <p className="text-sm text-muted-foreground">{view.subtitle}</p>
      </div>
      <div className="flex flex-col gap-1.5 rounded-[14px] border border-foreground p-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-base font-medium">{view.option.title}</span>
          <span className="text-xs text-success">{view.option.badge}</span>
        </div>
        <p className="text-sm text-muted-foreground">{view.option.detail}</p>
        <ul className="flex flex-col gap-1 text-sm">
          {view.option.points.map((point) => <li key={point}>{`✓ ${point}`}</li>)}
        </ul>
      </div>
      <p className="text-sm text-muted-foreground">{view.steps}</p>
      <Button className="min-h-12 text-base" onClick={onAddComputer}>{view.action}</Button>
    </section>
  );
}
