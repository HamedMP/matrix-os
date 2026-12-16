"use client";

/** The composer's model picker (design: SysComposer → model menu). Auto picks the owner's default route. */
import { ChevronDownIcon } from "../../lib/hugeicons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@matrix-os/ui/dropdown-menu";
import { COMPOSER_MODELS, type ComposerModel } from "./types";

function toModel(value: string): ComposerModel {
  return COMPOSER_MODELS.find((model) => model.id === value)?.id ?? "auto";
}

export function ModelMenu({ model, onModelChange }: { model: ComposerModel; onModelChange?(model: ComposerModel): void }) {
  const label = COMPOSER_MODELS.find((entry) => entry.id === model)?.label ?? "Auto";
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button type="button" className="bb-model" aria-label={`Model: ${label}`} disabled={!onModelChange}>
          {label}
          <ChevronDownIcon size={14} aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent portal={false} side="top" align="end" className="bb-menu">
        <DropdownMenuRadioGroup value={model} onValueChange={(value) => onModelChange?.(toModel(value))}>
          {COMPOSER_MODELS.map((entry) => (
            <DropdownMenuRadioItem key={entry.id} value={entry.id} indicator={false}>
              {entry.label}
              <span className="bb-menu-hint">{entry.hint}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
