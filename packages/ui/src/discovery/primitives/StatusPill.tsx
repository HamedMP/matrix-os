export type PillTone = "success" | "warning" | "danger" | "info" | "neutral";

export function StatusPill({ tone, children }: { tone: PillTone; children: React.ReactNode }) {
  return <span className={`mdisc-pill mdisc-pill-${tone}`}>{children}</span>;
}
