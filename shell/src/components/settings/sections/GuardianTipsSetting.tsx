"use client";
import { useId, useMemo } from "react";
import { GUARDIAN_TIPS_COPY, SetupTipsSwitch, useGuardianTipsSetting } from "@matrix-os/ui/guardian-tips";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getGatewayUrl } from "@/lib/gateway";
import { createShellGuardianTipsClient } from "@/lib/guardian-tips-client";
import { Bell } from "@/lib/hugeicons";

/** Web Desktop, Web Canvas and Web Mobile Settings -> System -> Notifications: the Guardian "Setup tips" switch. */
export function GuardianTipsSetting() {
  const base = getGatewayUrl();
  const client = useMemo(() => createShellGuardianTipsClient(base), [base]);
  const model = useGuardianTipsSetting(client);
  const descriptionId = useId();
  if (model.phase === "hidden") return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm flex items-center gap-2">
          <Bell className="size-4" />
          Notifications
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-medium">{GUARDIAN_TIPS_COPY.label}</p>
            <p id={descriptionId} className="text-xs text-muted-foreground">{GUARDIAN_TIPS_COPY.description}</p>
          </div>
          <SetupTipsSwitch
            className="shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            checkedColor="var(--primary)"
            uncheckedColor="var(--input)"
            thumbColor="var(--background)"
            aria-label={GUARDIAN_TIPS_COPY.label}
            aria-describedby={descriptionId}
            checked={model.enabled}
            disabled={model.phase !== "ready" || model.pending}
            onCheckedChange={model.setEnabled}
          />
        </div>
        {model.error ? <p role="alert" className="text-xs text-destructive">{model.error}</p> : null}
      </CardContent>
    </Card>
  );
}
