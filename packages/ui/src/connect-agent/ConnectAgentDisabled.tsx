"use client";

const PRIMARY = "var(--text-primary, var(--foreground, #171717))";
const SECONDARY = "var(--text-secondary, var(--muted-foreground, #737373))";
const LINE = "var(--border-default, #e5e5e5)";

/** Spec 2773 E14: what Connect your agent shows while the public API is off (rollout or kill switch). */
export function ConnectAgentDisabled() {
  return (
    <div role="status" className="mx-auto flex max-w-2xl flex-col gap-2 rounded-lg border p-6" style={{ borderColor: LINE }}>
      <div className="text-[14px] font-semibold" style={{ color: PRIMARY }}>Connecting agents is off right now</div>
      <p className="text-[13px]" style={{ color: SECONDARY }}>
        Outside agents and access tokens can&apos;t reach this computer at the moment. Your tokens are kept and work again when it&apos;s back on.
      </p>
    </div>
  );
}
