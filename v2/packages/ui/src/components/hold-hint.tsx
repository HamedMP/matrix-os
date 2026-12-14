type HoldHintProps = { readonly label: string; readonly visible: boolean };

const HoldHint = ({ label, visible }: HoldHintProps) => (
  <div
    role="status"
    aria-live="polite"
    data-visible={visible ? "" : undefined}
    className="pointer-events-none fixed top-1/3 left-1/2 z-50 -translate-x-1/2 scale-[0.975] rounded-lg border border-border bg-popover px-4 py-2.5 text-body text-popover-foreground opacity-0 shadow-md transition-[opacity,scale] duration-(--duration-menu-out) ease-menu-out data-visible:scale-100 data-visible:opacity-100 data-visible:duration-(--duration-menu-in) data-visible:ease-menu-in"
  >
    {label}
  </div>
);

export { HoldHint };
