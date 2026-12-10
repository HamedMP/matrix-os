import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check } from "lucide-react";
import type {
  CanonicalProviderCatalog,
  CanonicalProviderDriverKind,
  CanonicalProviderInstanceDescriptor,
  CanonicalProviderSetupAction,
} from "@matrix-os/contracts";
import { canonicalProviderFundingState } from "@matrix-os/contracts";
import { canonicalProviderAvailabilityLabel, type CanonicalProviderChoice } from "../../canonical-provider-choice.js";
import {
  chatPickerEntryForSelection,
  chatPickerEntryInstance,
  chatPickerEntryRecoveryInstances,
  chatPickerModelAvailabilityLabel,
  deriveChatPickerEntries,
  deriveChatPickerModelRows,
} from "../../chat-picker-entries.js";
import { ChatProviderLoadingIndicator } from "../../chat-provider-loading-indicator.js";
import { useLocalObservationExpiry } from "../../local-observation-expiry.js";
import "./studio-model-picker.css";

export interface StudioModelPickerEffort {
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
}

export interface StudioModelPickerContentProps {
  catalog: CanonicalProviderCatalog;
  choices: CanonicalProviderChoice[];
  selected: Pick<CanonicalProviderChoice, "instanceId" | "modelId"> | null;
  onSelect: (choice: CanonicalProviderChoice) => void;
  /** "For this chat · Main computer"; omitted, the header says only "For this chat". */
  computerLabel?: string;
  /** Effort for the selected model; the host owns the value. */
  effort?: StudioModelPickerEffort;
  /** The V3 access source for the selected route ("Claude Max · hamed@"), from the host's projection. */
  paidThrough?: string;
  lockedInstanceId?: string;
  loading?: boolean;
  renderDriverIcon?: (kind: CanonicalProviderDriverKind) => ReactNode;
  onSetupAction?: (instance: CanonicalProviderInstanceDescriptor, action: CanonicalProviderSetupAction) => void;
  onNewChat?: () => void;
}

/** Arrow keys move between sibling controls of one group (chips, models or effort segments). */
function moveFocus(event: KeyboardEvent<HTMLElement>, selector: string, keys: [string, string]) {
  if (event.key !== keys[0] && event.key !== keys[1]) return;
  const group = event.currentTarget.parentElement;
  const items = Array.from(group?.querySelectorAll<HTMLElement>(selector) ?? []).filter((item) => !(item as HTMLButtonElement).disabled);
  const index = items.indexOf(event.currentTarget);
  if (index < 0 || items.length === 0) return;
  event.preventDefault();
  items[(index + (event.key === keys[1] ? 1 : -1) + items.length) % items.length]?.focus();
}

/**
 * Studio model picker content (desktop take on mobile M5.4 `3223:6297`): "Choose model" for this chat, harness
 * chips, the harness's models, effort and the paid-through source. Same catalog data, selection and setup actions
 * as the classic two-pane picker; the trigger, toolbar placement and effort state stay with the host.
 */
export function StudioModelPickerContent({
  catalog, choices, selected, onSelect, computerLabel, effort, paidThrough, lockedInstanceId, loading = false,
  renderDriverIcon, onSetupAction, onNewChat,
}: StudioModelPickerContentProps) {
  // Display clock as an explicit input: local login labels change when an observation expires (also under React Compiler).
  const now = useLocalObservationExpiry(catalog.instances.map((instance) => instance.localObservation?.staleAfter)) ?? Date.now();
  const entries = deriveChatPickerEntries(catalog).filter((entry) => entry.instances.length > 0);
  const [activeId, setActiveId] = useState(() => chatPickerEntryForSelection(entries, selected?.instanceId));
  const headingId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const active = entries.find((entry) => entry.id === activeId) ?? entries[0];
  const activeInstance = chatPickerEntryInstance(active);
  const recovery = chatPickerEntryRecoveryInstances(active, selected?.instanceId)
    .filter((instance) => !loading || canonicalProviderFundingState(instance) === "credit_reserved");
  const rows = deriveChatPickerModelRows(catalog, choices)
    .filter((row) => active?.instances.some((instance) => instance.id === row.instanceId));

  return (
    <section className="st-model-picker" aria-labelledby={headingId}>
      <header className="st-model-picker-head">
        <h2 id={headingId} className="st-model-picker-title">Choose model</h2>
        <p className="st-model-picker-sub">{computerLabel ? `For this chat · ${computerLabel}` : "For this chat"}</p>
      </header>

      <div role="radiogroup" aria-label="Harness" className="st-model-chips">
        {entries.map((entry) => {
          const instance = chatPickerEntryInstance(entry);
          const locked = lockedInstanceId !== undefined && !entry.instances.some((candidate) => candidate.id === lockedInstanceId);
          const checked = entry.id === active?.id;
          const availability = instance ? canonicalProviderAvailabilityLabel(instance, now) : "Unavailable";
          return (
            <button key={entry.id} type="button" role="radio" aria-checked={checked} disabled={locked}
              tabIndex={checked ? 0 : -1} title={`${entry.label} · ${availability}`}
              aria-label={`${entry.label}, ${availability}`} className="st-model-chip"
              data-availability={instance?.availability ?? "unavailable"}
              onClick={() => setActiveId(entry.id)}
              onKeyDown={(event) => moveFocus(event, ".st-model-chip", ["ArrowLeft", "ArrowRight"])}>
              {renderDriverIcon ? <span aria-hidden className="st-model-chip-glyph">{renderDriverIcon(entry.iconKind)}</span> : null}
              <span>{entry.label}</span>
            </button>
          );
        })}
      </div>

      {lockedInstanceId ? (
        <div className="st-model-note">
          <span>This chat keeps its agent. Start a new chat to switch.</span>
          {onNewChat ? <button type="button" className="st-model-link" onClick={onNewChat}>New chat</button> : null}
        </div>
      ) : null}

      {loading ? <ChatProviderLoadingIndicator /> : null}
      {rows.length > 0 ? (
        <div ref={listRef} role="listbox" aria-label="Models" aria-busy={loading} className="st-model-list">
          {rows.map((row) => {
            const instance = catalog.instances.find((candidate) => candidate.id === row.instanceId);
            const isSelected = row.instanceId === selected?.instanceId && row.modelId === selected.modelId;
            const locked = lockedInstanceId !== undefined && row.instanceId !== lockedInstanceId;
            const status = chatPickerModelAvailabilityLabel(row, instance, now);
            const ready = instance?.availability === "available" && row.modelAvailability === "available";
            const note = [row.connectionLabel && row.connectionLabel !== row.harnessLabel ? row.connectionLabel : null, ready ? null : status]
              .filter(Boolean).join(" · ");
            const choice = row.choice;
            return (
              <button key={`${row.instanceId}:${row.modelId}`} type="button" role="option" aria-selected={isSelected}
                aria-label={`${row.modelLabel}${note ? `, ${note}` : ""}`} disabled={loading || locked || !choice}
                className="st-model-row"
                onClick={() => { if (choice) onSelect(choice); }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") { event.preventDefault(); event.currentTarget.click(); return; }
                  moveFocus(event, ".st-model-row", ["ArrowUp", "ArrowDown"]);
                }}>
                <span className="st-model-row-text">
                  <span className="st-model-name">{row.modelLabel}</span>
                  {note ? <span className="st-model-row-note">{note}</span> : null}
                </span>
                {isSelected ? <Check aria-hidden className="st-model-check" strokeWidth={2} /> : null}
              </button>
            );
          })}
        </div>
      ) : !loading && activeInstance?.availability === "available" ? (
        <p role="status" className="st-model-empty">No models found.</p>
      ) : null}

      {recovery.map((instance) => (
        <div key={instance.id} className="st-model-setup">
          <p>{canonicalProviderAvailabilityLabel(instance, now)}</p>
          {canonicalProviderFundingState(instance) === "credit_reserved" ? <p>Your credit is reserved while usage is confirmed.</p> : null}
          {onSetupAction ? (
            <div className="st-model-setup-actions">
              {instance.setupActions.map((action) => (
                <button key={action.id} type="button" className="st-model-setup-btn" onClick={() => onSetupAction(instance, action)}>{action.label}</button>
              ))}
            </div>
          ) : null}
        </div>
      ))}

      {effort && effort.options.length > 1 ? (
        <div className="st-model-field">
          <span className="st-model-field-label" id={`${headingId}-effort`}>Effort</span>
          <div role="radiogroup" aria-labelledby={`${headingId}-effort`} className="st-model-segments">
            {effort.options.map((option) => {
              const checked = option.value === effort.value;
              return (
                <button key={option.value} type="button" role="radio" aria-checked={checked} tabIndex={checked ? 0 : -1}
                  className="st-model-segment" onClick={() => effort.onChange(option.value)}
                  onKeyDown={(event) => moveFocus(event, ".st-model-segment", ["ArrowLeft", "ArrowRight"])}>
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {paidThrough ? (
        <div className="st-model-fact">
          <span>Paid through</span>
          <strong>{paidThrough}</strong>
        </div>
      ) : null}
    </section>
  );
}
