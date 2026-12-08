"use client";

import { useCallback, useEffect, useId, useState } from "react";
import Image from "next/image";
import { CheckIcon, Loader2Icon, ServerIcon } from "@/lib/hugeicons";
import { MATRIX_TELEMETRY_EVENTS } from "@matrix-os/observability/events";
import { FREE_PLAN_COPY } from "@matrix-os/contracts/free-plan-copy";
import { freeSleepCopy, useStudioLifecycleEnabled } from "@/lib/billing";

import {
  capturePostHogEvent,
  setPostHogPersonPropertiesOnce,
} from "@/lib/posthog-client";

import {
  defaultDeveloperTools,
  developerToolOptions,
  nextDeveloperToolsSelection,
  type DeveloperToolId,
} from "./developer-tools";

const ACQUISITION_QUESTION_ID = "acquisition_source_v1";
const ACQUISITION_SURFACE = "settings_default_installs";

const acquisitionSourceOptions = [
  { id: "tiktok", label: "TikTok" },
  { id: "instagram", label: "Instagram" },
  { id: "youtube", label: "YouTube" },
  { id: "x_twitter", label: "X / Twitter" },
  { id: "reddit", label: "Reddit" },
  { id: "google_search", label: "Google / Search" },
  { id: "friend_or_colleague", label: "A friend or colleague" },
  { id: "other", label: "Other" },
] as const;

type AcquisitionSource = typeof acquisitionSourceOptions[number]["id"];

/**
 * What the install step calls the machine being built. Paid computers are
 * VPSes; free computers are VMs on Matrix metal hosts, so they are just "your
 * computer" (spec 2691).
 */
const INSTALL_TARGET_COPY = {
  vps: {
    footer: "You can install or sign into agents anytime from the terminal’s + menu after the VPS is ready.",
    buildLabel: "Build VPS",
  },
  computer: {
    footer: "You can install or sign into agents anytime from the terminal’s + menu after your computer is ready.",
    buildLabel: FREE_PLAN_COPY.setupLabel,
  },
} as const;

type InstallTarget = keyof typeof INSTALL_TARGET_COPY;

/**
 * Free computers always preinstall these two agents: the free disk is sized
 * for them (spec 2691, ENG-520), so the free install step shows them read-only.
 */
const FREE_PREINSTALLED_TOOL_IDS: readonly DeveloperToolId[] = ["claude-code", "codex"];
const FREE_PREINSTALLS_NOTE = FREE_PLAN_COPY.preinstalls;

function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
    return true;
  }
  if (target instanceof HTMLInputElement) {
    return !["checkbox", "radio", "button", "submit", "reset"].includes(target.type);
  }
  return false;
}

function AcquisitionSourceStep({ onContinue }: { onContinue: () => void }) {
  const [selectedSource, setSelectedSource] = useState<AcquisitionSource | null>(null);

  useEffect(() => {
    capturePostHogEvent(MATRIX_TELEMETRY_EVENTS.ONBOARDING_ACQUISITION_SOURCE_VIEWED, {
      question_id: ACQUISITION_QUESTION_ID,
      surface: ACQUISITION_SURFACE,
    });
  }, []);

  const submitSource = useCallback((): void => {
    if (!selectedSource) return;
    capturePostHogEvent(MATRIX_TELEMETRY_EVENTS.ONBOARDING_ACQUISITION_SOURCE_SUBMITTED, {
      question_id: ACQUISITION_QUESTION_ID,
      source: selectedSource,
      surface: ACQUISITION_SURFACE,
    });
    setPostHogPersonPropertiesOnce({
      acquisition_source: selectedSource,
      acquisition_source_question: ACQUISITION_QUESTION_ID,
    });
    onContinue();
  }, [onContinue, selectedSource]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || isTextEntryTarget(event.target)) return;
      const optionIndex = Number(event.key) - 1;
      const option = acquisitionSourceOptions[optionIndex];
      if (option) {
        event.preventDefault();
        setSelectedSource(option.id);
        return;
      }
      if (event.key === "Enter" && selectedSource) {
        event.preventDefault();
        submitSource();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedSource, submitSource]);

  return (
    <div className="onboarding-step-enter mx-auto flex w-full max-w-5xl flex-col gap-5 p-4 text-left sm:p-6">
      <header>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-ember">One quick question</p>
        <h2 className="mt-2 text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
          How did you hear about Matrix?
        </h2>
        <p className="mt-1 max-w-2xl text-sm leading-6 text-muted-foreground">
          This helps us understand which communities are bringing people into Matrix OS.
        </p>
      </header>

      <fieldset>
        <legend className="sr-only">Choose where you first heard about Matrix</legend>
        <ol aria-label="Acquisition sources" className="flex max-w-3xl flex-col gap-2">
          {acquisitionSourceOptions.map((option, index) => {
            const selected = selectedSource === option.id;
            return (
              <li
                key={option.id}
                className="onboarding-choice-enter"
                style={{ animationDelay: `${index * 38}ms` }}
              >
                <label
                  className={`group flex min-h-11 cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-sm font-medium transition-all duration-200 active:scale-[0.995] ${
                    selected
                      ? "translate-x-1 border-ember bg-ember/10 text-deep shadow-[0_10px_28px_rgba(83,68,48,0.10)]"
                      : "border-border/70 bg-background/65 text-foreground hover:translate-x-0.5 hover:border-forest/30 hover:bg-background"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <kbd
                      aria-hidden="true"
                      className={`grid size-7 shrink-0 place-items-center rounded-lg border font-mono text-[11px] transition-colors ${
                        selected
                          ? "border-ember/35 bg-ember text-white"
                          : "border-forest/15 bg-white/80 text-forest/55 group-hover:text-forest"
                      }`}
                    >
                      {index + 1}
                    </kbd>
                    <span>{option.label}</span>
                  </span>
                  <input
                    type="radio"
                    name="acquisition-source"
                    value={option.id}
                    checked={selected}
                    onChange={() => setSelectedSource(option.id)}
                    className="sr-only"
                  />
                  <span
                    className={`flex size-5 items-center justify-center rounded-full border transition-colors ${
                      selected ? "border-ember bg-ember text-white" : "border-forest/20 bg-white/80"
                    }`}
                    aria-hidden="true"
                  >
                    {selected ? <CheckIcon className="onboarding-selection-pop size-3.5" /> : null}
                  </span>
                </label>
              </li>
            );
          })}
        </ol>
      </fieldset>

      <div className="flex justify-end">
        <button
          type="button"
          aria-label="Continue"
          onClick={submitSource}
          disabled={!selectedSource}
          className="inline-flex h-11 items-center justify-center rounded-xl bg-forest px-6 text-sm font-semibold text-white shadow-[0_14px_30px_rgba(63,74,58,0.18)] transition hover:bg-forest/90 disabled:cursor-not-allowed disabled:opacity-45"
        >
          <span>Continue</span>
          <kbd className="ml-2 rounded-md border border-white/15 bg-white/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-white/75">
            Enter ↵
          </kbd>
        </button>
      </div>
    </div>
  );
}

function DeveloperToolLogo({ logoPath }: { logoPath: string }) {
  return (
    <span
      className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-white/15 bg-[#2F392C] p-1.5 shadow-sm"
      aria-hidden="true"
    >
      <Image src={logoPath} alt="" width={20} height={20} className="size-full object-contain" draggable={false} />
    </span>
  );
}

export function DeveloperToolsSelector({
  selectedTools,
  onToggle,
  onClear,
  variant = "default",
  singleChoice = false,
}: {
  selectedTools: DeveloperToolId[];
  onToggle: (tool: DeveloperToolId) => void;
  onClear?: () => void;
  variant?: "default" | "billing";
  singleChoice?: boolean;
}) {
  // The selector is bounded to the four supported developer tools.
  const selectedToolIds = new Set(selectedTools);
  const billingLayout = variant === "billing";
  const radioGroupName = useId();
  const detail = singleChoice
    ? "Preinstall one coding agent, or choose None."
    : "Choose command-line agents to preinstall on this VPS.";

  return (
    <section className="@container max-w-3xl rounded-2xl border border-border/70 bg-background/55 p-3 sm:p-4">
      <div className="mb-3 flex flex-col gap-1 px-1 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <h4 className="shrink-0 text-sm font-semibold text-deep">Developer tools</h4>
        <p className={`text-xs ${singleChoice ? "text-forest/65" : "text-forest/45"}`}>{detail}</p>
      </div>
      <ol
        aria-label="Coding agents"
        role={singleChoice ? "radiogroup" : undefined}
        className={billingLayout ? "grid grid-cols-1 gap-2 @md:grid-cols-2" : "flex flex-col gap-2"}
      >
        {developerToolOptions.map((tool, index) => {
          const checked = selectedToolIds.has(tool.id);
          return (
            <li
              key={tool.id}
              className="onboarding-choice-enter"
              style={{ animationDelay: `${index * 48}ms` }}
            >
              <label
                className={`group flex min-h-14 cursor-pointer items-center justify-between rounded-xl border px-3 py-2 transition-all duration-200 active:scale-[0.995] ${
                  checked
                    ? billingLayout
                      ? "border-[#0E3422] bg-[#F4F7ED] shadow-[0_8px_24px_rgba(14,52,34,0.08)]"
                      : "translate-x-1 border-ember bg-[#fff7ec] shadow-[0_10px_28px_rgba(83,68,48,0.10)]"
                    : "border-forest/10 bg-white/90 hover:translate-x-0.5 hover:border-forest/25"
                }`}
              >
                <span className="flex min-w-0 flex-1 items-center gap-2.5">
                  <kbd
                    aria-hidden="true"
                    className={`grid size-7 shrink-0 place-items-center rounded-lg border font-mono text-[11px] transition-colors ${
                      checked
                        ? billingLayout
                          ? "border-[#BED77B] bg-[#BED77B] text-[#0E3422]"
                          : "border-ember/35 bg-ember text-white"
                        : "border-forest/15 bg-white text-forest/55 group-hover:text-forest"
                    }`}
                  >
                    {index + 1}
                  </kbd>
                  <DeveloperToolLogo logoPath={tool.logoPath} />
                  <span className="block min-w-0 whitespace-normal break-words text-sm font-medium leading-5 text-deep">
                    {tool.label}
                  </span>
                </span>
                <input
                  type={singleChoice ? "radio" : "checkbox"}
                  name={singleChoice ? radioGroupName : undefined}
                  aria-label={tool.label}
                  checked={checked}
                  onChange={() => onToggle(tool.id)}
                  className="sr-only"
                />
                <span
                  className={`flex size-5 items-center justify-center rounded-full border transition-colors ${
                    checked
                      ? billingLayout
                        ? "border-[#0E3422] bg-[#BED77B] text-[#0E3422]"
                        : "border-ember bg-ember text-white"
                      : "border-forest/20 bg-white"
                  }`}
                  aria-hidden="true"
                >
                  {checked ? <CheckIcon className="onboarding-selection-pop size-3.5" /> : null}
                </span>
              </label>
            </li>
          );
        })}
        {singleChoice ? (
          <li className="onboarding-choice-enter" style={{ animationDelay: `${developerToolOptions.length * 48}ms` }}>
            <label
              className={`group flex min-h-14 cursor-pointer items-center justify-between rounded-xl border px-3 py-2 transition-all duration-200 active:scale-[0.995] ${
                selectedTools.length === 0
                  ? billingLayout
                    ? "border-forest bg-forest/5 shadow-sm"
                    : "translate-x-1 border-ember bg-ember/5 shadow-sm"
                  : "border-forest/10 bg-white/90 hover:translate-x-0.5 hover:border-forest/25"
              }`}
            >
              <span className="flex min-w-0 flex-1 items-center gap-2.5">
                <kbd
                  aria-hidden="true"
                  className={`grid size-7 shrink-0 place-items-center rounded-lg border font-mono text-[11px] transition-colors ${
                    selectedTools.length === 0
                      ? billingLayout
                        ? "border-forest bg-forest text-white"
                        : "border-ember/35 bg-ember text-white"
                      : "border-forest/15 bg-white text-forest/55 group-hover:text-forest"
                  }`}
                >
                  {developerToolOptions.length + 1}
                </kbd>
                <span
                  className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-white/15 bg-deep text-white shadow-sm"
                  aria-hidden="true"
                >
                  <ServerIcon className="size-5" />
                </span>
                <span className="block min-w-0 whitespace-normal break-words text-sm font-medium leading-5 text-deep">
                  None
                </span>
              </span>
              <input
                type="radio"
                name={radioGroupName}
                aria-label="None"
                checked={selectedTools.length === 0}
                onChange={() => onClear?.()}
                className="sr-only"
              />
              <span
                className={`flex size-5 items-center justify-center rounded-full border transition-colors ${
                  selectedTools.length === 0
                    ? billingLayout
                      ? "border-forest bg-forest text-white"
                      : "border-ember bg-ember text-white"
                    : "border-forest/20 bg-white"
                }`}
                aria-hidden="true"
              >
                {selectedTools.length === 0 ? <CheckIcon className="onboarding-selection-pop size-3.5" /> : null}
              </span>
            </label>
          </li>
        ) : null}
      </ol>
    </section>
  );
}

/** The free plan's fixed preinstalls, shown read-only in place of the selector. */
function FreePreinstallsNote() {
  const studioLifecycle = useStudioLifecycleEnabled();
  const tools = developerToolOptions.filter((tool) => FREE_PREINSTALLED_TOOL_IDS.includes(tool.id));
  return (
    <section className="max-w-3xl rounded-2xl border border-border/70 bg-background/55 p-3 sm:p-4">
      <div className="mb-3 flex items-center gap-4 px-1">
        <h4 className="shrink-0 text-sm font-semibold text-deep">Developer tools</h4>
        <ul aria-label="Preinstalled coding agents" className="flex flex-wrap items-center gap-3">
          {tools.map((tool) => (
            <li key={tool.id} className="flex items-center gap-2 text-sm text-deep">
              <DeveloperToolLogo logoPath={tool.logoPath} />
              {tool.label}
            </li>
          ))}
        </ul>
      </div>
      <p className="px-1 text-xs text-forest/65">{FREE_PREINSTALLS_NOTE}</p>
      <p className="mt-2 px-1 text-xs text-forest/65">{freeSleepCopy(studioLifecycle)}</p>
    </section>
  );
}

export function DefaultInstallsStep({
  onBuild,
  loading = false,
  error = null,
  collectAcquisitionSource = false,
  onAcquisitionSourceAnswered,
  freePlan = false,
}: {
  /** Called with the selected tools; on the free plan, with its fixed preinstalls. */
  onBuild: (tools: DeveloperToolId[]) => void;
  loading?: boolean;
  error?: string | null;
  collectAcquisitionSource?: boolean;
  /** Lets the owner of this step skip the question if the step is shown again. */
  onAcquisitionSourceAnswered?: () => void;
  /** The owner is building their free metal computer, not a paid VPS. */
  freePlan?: boolean;
}) {
  const target: InstallTarget = freePlan ? "computer" : "vps";
  const copy = INSTALL_TARGET_COPY[target];
  // A refused free start (a full free plan, or another refusal) is retried with the same button.
  const buildLabel = freePlan && error ? FREE_PLAN_COPY.retryLabel : copy.buildLabel;
  const [step, setStep] = useState<"acquisition" | "installs">(
    collectAcquisitionSource ? "acquisition" : "installs",
  );
  const [selectedTools, setSelectedTools] = useState<DeveloperToolId[]>(defaultDeveloperTools);

  const toggleTool = useCallback((tool: DeveloperToolId): void => {
    setSelectedTools((current) => nextDeveloperToolsSelection(current, tool));
  }, []);

  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- stable identity is required by the global keydown effect below while the closure must refresh when the selected snapshot changes.
  const buildWithSelectedTools = useCallback((): void => {
    if (loading) return;
    onBuild(freePlan ? [...FREE_PREINSTALLED_TOOL_IDS] : [...selectedTools]);
  }, [freePlan, loading, onBuild, selectedTools]);

  useEffect(() => {
    if (step !== "installs") return;

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || isTextEntryTarget(event.target)) return;
      const toolIndex = Number(event.key) - 1;
      const tool = freePlan ? undefined : developerToolOptions[toolIndex];
      if (tool) {
        event.preventDefault();
        toggleTool(tool.id);
        return;
      }
      if (event.key === "Enter" && !loading) {
        event.preventDefault();
        buildWithSelectedTools();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [buildWithSelectedTools, freePlan, loading, step, toggleTool]);

  if (step === "acquisition") {
    return (
      <AcquisitionSourceStep
        onContinue={() => {
          onAcquisitionSourceAnswered?.();
          setStep("installs");
        }}
      />
    );
  }

  return (
    <div className="onboarding-step-enter mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 text-left sm:gap-5 sm:p-6">
      <header>
        <h2 className="text-lg font-semibold text-foreground">Default installs</h2>
        <p className="mt-1 max-w-2xl text-sm leading-6 text-muted-foreground">
          {freePlan
            ? "Matrix preinstalls coding agents on your free computer."
            : "Choose the coding agents Matrix should preinstall. You can select any combination, including none."}
        </p>
      </header>

      {freePlan
        ? <FreePreinstallsNote />
        : <DeveloperToolsSelector selectedTools={selectedTools} onToggle={toggleTool} />}

      {error ? (
        <p className="rounded-xl border border-ember/25 bg-ember/10 px-3 py-2 text-sm text-deep" role="alert">
          {error}
        </p>
      ) : null}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-forest/55">
          {copy.footer}
        </p>
        <button
          type="button"
          aria-label={buildLabel}
          onClick={buildWithSelectedTools}
          disabled={loading}
          aria-busy={loading}
          className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-forest px-5 text-sm font-semibold text-white shadow-[0_14px_30px_rgba(63,74,58,0.18)] transition hover:bg-forest/90 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {loading ? (
            <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
          ) : (
            <ServerIcon className="size-4" aria-hidden="true" />
          )}
          <span>{buildLabel}</span>
          <kbd className="rounded-md border border-white/15 bg-white/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-white/75">
            Enter ↵
          </kbd>
        </button>
      </div>
    </div>
  );
}
