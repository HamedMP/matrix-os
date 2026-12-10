"use client";

import { Check } from "lucide-react";
import { useId } from "react";
import type { ExportSourceKind, ImportSourceRow } from "@matrix-os/contracts/growth";
import { RadioGroup, RadioGroupItem } from "../RadioGroup.js";

const providers = {
  chatgpt_export: {
    name: "ChatGPT", detail: "Settings › Data controls › Export data",
    logo: new URL("./import-chatgpt.svg", import.meta.url).href,
  },
  claude_export: {
    name: "Claude", detail: "Settings › Privacy › Export data",
    logo: new URL("./import-claude.svg", import.meta.url).href,
  },
  gemini_takeout: {
    name: "Gemini", detail: "Google Takeout › Gemini apps",
    logo: new URL("./import-gemini.svg", import.meta.url).href,
  },
};

interface OnboardingExportChoicesProps {
  rows: readonly ImportSourceRow[];
  selected: ExportSourceKind;
  onSelect: (source: ExportSourceKind) => void;
}

export function OnboardingExportChoices({ rows, selected, onSelect }: OnboardingExportChoicesProps) {
  const descriptionId = useId();
  return (
    <RadioGroup className="growth-import-choices" aria-label="Export source" value={selected}
      onValueChange={value => {
        const row = rows.find(candidate => candidate.kind === value);
        if (row?.action === "upload" && row.enabled) onSelect(row.kind);
      }}>
      {rows.filter(row => row.action === "upload").map(row => {
        const provider = providers[row.kind];
        const detailId = `${descriptionId}-${row.kind}`;
        return (
          <div className="growth-import-choice" data-source={row.kind} data-selected={selected === row.kind} key={row.kind}>
            <img src={provider.logo} alt="" width={20} height={20} />
            <div className="growth-import-choice-text">
              {provider.name}
              <small id={detailId}>{provider.detail}</small>
            </div>
            {selected === row.kind && <Check size={14} aria-hidden="true" />}
            <RadioGroupItem tone="studio" className="growth-import-choice-hit"
              value={row.kind} aria-label={provider.name} aria-describedby={detailId} disabled={!row.enabled} />
          </div>
        );
      })}
    </RadioGroup>
  );
}
