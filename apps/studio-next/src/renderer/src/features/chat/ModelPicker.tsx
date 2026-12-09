import type { CanonicalChatModelSelection, CanonicalProviderCatalog } from "@matrix-os/contracts";
import { AgentMark, ModelMenu, ModelTrigger, type ModelGroup } from "@matrix-os/studio-ui";
import { useMemo, useRef, useState } from "react";
import { effortOption, harnessOf, instanceById, pickerGroups, routeId, selectionForRoute, type HarnessMark } from "./catalog";

/**
 * Studio/Model trigger + menu (3034:343, 3034:399) on the live admission catalog: every
 * harness (Claude, Codex, OpenCode, Pi, Hermes, Matrix AI) with its models; unavailable ones
 * stay visible with the reason. A chat bound to a harness keeps the others disabled.
 */
export interface ModelDisplay { harness: HarnessMark; model: string; effort?: string }

export function ModelPicker({ catalog, keyless, selection, onChange, lockedInstanceId, display, open: controlledOpen, onOpenChange }: {
  catalog: CanonicalProviderCatalog | null;
  /** Instances that run free models with no login (group reads "Free · no sign-in needed"). */
  keyless?: ReadonlySet<string>;
  selection: CanonicalChatModelSelection | undefined;
  onChange(next: CanonicalChatModelSelection): void;
  lockedInstanceId?: string;
  /** Fixed trigger text (design fixtures). */
  display?: ModelDisplay;
  open?: boolean;
  onOpenChange?(open: boolean): void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = (next: boolean) => { setLocalOpen(next); onOpenChange?.(next); };

  const groups: ModelGroup[] = useMemo(() => (catalog ? pickerGroups(catalog, { ...(lockedInstanceId ? { lockedInstanceId } : {}), ...(keyless ? { keyless } : {}) }) : []).map((group) => ({
    label: group.label,
    routes: group.routes.map((route) => ({
      id: route.id, label: route.label, mark: <AgentMark agent={route.harness} letter={route.label.slice(0, 1)} />,
      ...(route.note ? { note: route.note } : {}), ...(route.disabled ? { disabled: true } : {}),
    })),
  })), [catalog, keyless, lockedInstanceId]);

  const instance = catalog ? instanceById(catalog, selection?.instanceId) : undefined;
  const effort = instance ? effortOption(instance) : undefined;
  const effortValue = selection?.options?.find((option) => option.id === effort?.id)?.value;
  const modelName = instance?.models.find((model) => model.id === selection?.model)?.displayName;

  const shown: ModelDisplay = display ?? {
    harness: instance ? harnessOf(instance.driverKind) : "matrix",
    model: modelName ?? (catalog ? "Choose a model" : "Loading models"),
    ...(effort && typeof effortValue === "string" ? { effort: effort.values?.find((value) => value.value === effortValue)?.label ?? effortValue } : {}),
  };

  return (
    <>
      <ModelTrigger
        buttonRef={anchor}
        expanded={open}
        onClick={() => setOpen(!open)}
        mark={<AgentMark agent={shown.harness} />}
        model={shown.model}
        {...(shown.effort ? { effort: shown.effort } : {})}
      />
      <ModelMenu
        anchor={anchor}
        open={open}
        onClose={() => setOpen(false)}
        groups={groups}
        selected={selection ? routeId(selection.instanceId, selection.model) : ""}
        onSelect={(id) => {
          if (!catalog || !selection) {
            const next = catalog ? selectionForRoute(catalog, id, { instanceId: "", model: "" }) : undefined;
            if (next) onChange(next);
            return;
          }
          const next = selectionForRoute(catalog, id, selection);
          if (next) onChange(next);
        }}
        {...(effort && selection && typeof effortValue === "string" ? {
          effort: effortValue,
          efforts: (effort.values ?? []).map((value) => ({ value: value.value, label: value.label })),
          onEffort: (value: string) => onChange({
            ...selection,
            options: [...(selection.options ?? []).filter((option) => option.id !== effort.id), { id: effort.id, value }],
          }),
        } : {})}
      />
    </>
  );
}
