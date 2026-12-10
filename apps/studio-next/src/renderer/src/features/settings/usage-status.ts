import { Gauge } from "lucide-react";
import { createElement, useEffect, useMemo } from "react";
import { Icon } from "@matrix-os/studio-ui";
import type { StatusItem } from "@/platform/feature";
import { fixtureActive } from "@/platform/launch";
import { useComputers } from "@/platform/use-computers";
import { formatUsd, mergeReports, type UsageReports } from "./data/usage";
import { useUsage } from "./data/usage-store";
import { openSettings } from "./store";

/**
 * Status bar "$41 today" (Figma 3088:39504): today's estimated AI spend across your computers,
 * from the same `/api/ai-usage` reports Settings › AI usage reads (one shared store). Read once
 * shortly after launch and every five minutes; a click opens AI usage.
 */
const FIRST_READ_MS = 2_500;
const REFRESH_MS = 5 * 60_000;

/** Local calendar day as the gateway keys it when asked in this time zone: "2026-12-10". */
export function localDay(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Today's estimated USD over every computer's "all harnesses" report: 0 when nothing ran today,
 * null when there is no report, or today's tokens have no price (unknown is never shown as $0).
 */
export function spendToday(perComputer: readonly UsageReports[], day: string): number | null {
  let total: number | null = null;
  for (const report of mergeReports(perComputer)) {
    if (report.agent !== "") continue;
    const today = report.summary.daily.find((entry) => entry.day === day);
    if (today?.estimatedUsd != null) total = Math.max(total ?? 0, today.estimatedUsd);
    else if (!today || today.tokens === 0) total ??= 0;
    else return null;
  }
  return total;
}

export function useSpendItem(): StatusItem | null {
  const { computers } = useComputers();
  const slots = useMemo(
    () => computers.filter((computer) => computer.kind !== "this-mac" && computer.health !== "offline").map((computer) => computer.slot).sort(),
    [computers],
  );
  const key = slots.join(",");
  const bySlot = useUsage((state) => state.bySlot);
  useEffect(() => {
    if (fixtureActive("figma") || !key) return;
    const list = key.split(",");
    const first = setTimeout(() => useUsage.getState().load(list), FIRST_READ_MS);
    const timer = setInterval(() => { if (document.visibilityState === "visible") useUsage.getState().load(list, true); }, REFRESH_MS);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [key]);
  const usd = useMemo(() => {
    const ready = slots.map((slot) => bySlot[slot]).filter((entry) => entry?.status === "ready").map((entry) => entry!.reports);
    return ready.length ? spendToday(ready, localDay()) : null;
  }, [bySlot, slots]);
  if (fixtureActive("figma") || usd == null) return null;
  return {
    icon: createElement(Icon, { icon: Gauge, size: 12, className: "text-text-muted" }),
    label: `${formatUsd(usd, usd >= 100)} today`,
    title: "Estimated AI spend today · open AI usage",
    onClick: () => openSettings("ai-usage"),
  };
}
