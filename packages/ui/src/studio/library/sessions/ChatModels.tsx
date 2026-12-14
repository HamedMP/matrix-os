"use client";

import type { CanonicalProviderCatalog } from "@matrix-os/contracts";
import { Check, ChevronDown } from "lucide-react";
import { useMemo, useState } from "react";
import { completeCanonicalComposerSelection, createCanonicalComposerSelection, updateCanonicalComposerOption,
  type CanonicalComposerSelection } from "../../../canonical-composer-selection.js";
import { deriveCanonicalProviderChoices } from "../../../canonical-provider-choice.js";
import { findEffortOption } from "../../../chat/composer/effort-option.js";
import { deriveChatPickerModelRows } from "../../../chat-picker-entries.js";
import { Cut, Flyout, PickerList, Row } from "../ui/index.js";
import { PickerSegments, PickerSheet } from "./Picker.js";
import { SessionMark } from "./SessionMark.js";

export function libraryChatSelection(catalog: CanonicalProviderCatalog, selection?: CanonicalComposerSelection) {
  if (selection) return selection;
  const initial = createCanonicalComposerSelection(catalog);
  if (!initial) return null;
  const instance = catalog.instances.find(entry => entry.id === initial.instanceId);
  return instance?.supports.permissionModes.includes("supervised") ? { ...initial, permissionMode: "supervised" } : initial;
}

export function ChatModels({ catalog, selection, onChange, disabled }: {
  catalog: CanonicalProviderCatalog | null | undefined;
  selection: CanonicalComposerSelection | null;
  onChange(selection: CanonicalComposerSelection): void;
  disabled?: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const menus = useMemo(() => catalog
    ? deriveChatPickerModelRows(catalog, deriveCanonicalProviderChoices(catalog)) : [], [catalog]);
  const instance = catalog?.instances.find(entry => entry.id === selection?.instanceId);
  const model = instance?.models.find(entry => entry.id === selection?.model);
  const option = findEffortOption(instance?.options ?? []);
  const effort = option?.values?.find(entry => entry.value === selection?.options.find(value => value.id === option.id)?.value);
  const words = query.trim().toLowerCase().split(/\s+/);
  const matches = menus.filter(row => {
    const searchable = `${row.modelLabel} ${row.harnessLabel} ${row.connectionLabel ?? ""}`.toLowerCase();
    return words.every(word => searchable.includes(word));
  });
  const modelId = (row: typeof matches[number]) => JSON.stringify([row.instanceId, row.modelId]);
  const close = () => setOpen(false);
  return <>
    <Row className="st-lib-chat-model" aria-label="Choose model" aria-haspopup="dialog" aria-expanded={open} disabled={disabled}
      onClick={event => {
        setAnchor(event.currentTarget);
        if (!open) setQuery("");
        setOpen(!open);
      }}>
      {model && <SessionMark driver={instance?.driverKind} label={model.displayName} size={17} />}
      <Cut>{model?.displayName ?? "Choose model"}</Cut>{effort && <small>{effort.label ?? effort.value}</small>}<ChevronDown aria-hidden />
    </Row>
    {anchor && <Flyout anchor={anchor} open={open} label="Choose model" onClose={close} className="st-lib-model-picker">
      <PickerSheet title="Choose model" onClose={close}>
        <PickerList label="Search models" placeholder="Search models" query={query} onQuery={setQuery}
          items={matches.map(row => ({ id: modelId(row), label: `${row.modelLabel} · ${row.harnessLabel}`,
            disabled: !row.choice || !catalog?.instances.find(instance => instance.id === row.instanceId)?.supports.rootChat,
            content: <>
              <SessionMark driver={row.driverKind} label={row.modelLabel} size={18} />
              <Cut>{row.modelLabel}<small>{row.harnessLabel}{row.connectionLabel ? ` · ${row.connectionLabel}` : ""}</small></Cut>
              {selection?.instanceId === row.instanceId && selection.model === row.modelId && <Check size={14} aria-hidden />}
            </>,
          }))}
          empty={<p>{catalog ? "No models found." : "Models are unavailable on this computer."}</p>}
          onSelect={id => {
            const row = matches.find(item => modelId(item) === id);
            if (!catalog || !row?.choice) return;
            const choice = row.choice;
            const next = completeCanonicalComposerSelection(catalog, {
              instanceId: choice.instanceId, model: choice.modelId, options: choice.selectedOptions,
              permissionMode: choice.permissionModes.includes("supervised") ? "supervised" : choice.permissionMode,
              interactionMode: choice.interactionMode,
            });
            if (next) onChange(next);
            close();
          }} />
        {catalog && selection && option && option.values && option.values.length > 1 && <>
          <span className="st-lib-model-effort-label">Effort</span>
          <PickerSegments label="Effort" active={option.values.findIndex(item => item.value === effort?.value)}>{option.values.map(item => <Row key={String(item.value)} aria-pressed={effort?.value === item.value}
            onClick={() => onChange(updateCanonicalComposerOption(catalog, selection, option.id, item.value))}>{item.label ?? item.value}</Row>)}</PickerSegments>
        </>}
      </PickerSheet>
    </Flyout>}
  </>;
}
