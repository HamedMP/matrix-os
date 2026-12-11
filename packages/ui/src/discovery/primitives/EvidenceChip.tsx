import { BookOpen, Download, ListChecks, Mic, Monitor } from "lucide-react";

export type EvidenceKind = "interviews" | "captures" | "erp_events" | "sops" | "responses";

const ICONS = { interviews: Mic, captures: Monitor, erp_events: Download, sops: BookOpen, responses: ListChecks } as const;
const NOUNS: Record<EvidenceKind, [string, string]> = {
  interviews: ["interview", "interviews"],
  captures: ["capture", "captures"],
  erp_events: ["ERP event", "ERP events"],
  sops: ["SOP", "SOPs"],
  responses: ["response", "responses"],
};

/** Discover/Evidence chip: names its kind and count (information scent). */
export function EvidenceChip({ kind, count }: { kind: EvidenceKind; count: number }) {
  const Icon = ICONS[kind];
  const [one, many] = NOUNS[kind];
  return (
    <span className="mdisc-chip">
      <Icon size={13} aria-hidden="true" />
      {count.toLocaleString("en-US")} {count === 1 ? one : many}
    </span>
  );
}
