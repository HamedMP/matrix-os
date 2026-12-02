import { useState } from "react";
import { APP_OS_SCOPES, appOsDisplayName, appOsScopeSatisfied, type AppOsScope } from "@matrix-os/contracts/app-os";

import { SettingsGroup, SettingsPage, SettingsRow } from "@/components/settings/SettingsSurface";
import { Button, ConfirmDialog, SectionLabel, Spacer, Text } from "@/components/ui";
import { useAppPermissions } from "@/lib/queries/use-app-permissions";

export default function AppPermissionsScreen() {
  const { computer, apps, hasNoComputer, isError, reload, revoke } = useAppPermissions();
  const [chosen, setChosen] = useState<{ computer: string; app: string; name: string; scope: AppOsScope } | null>(null);

  // A confirmation is for the computer it was opened on.
  if (chosen && chosen.computer !== computer) setChosen(null);

  function choose(next: typeof chosen) {
    revoke.reset();
    setChosen(next);
  }

  function consequence({ app, name, scope }: NonNullable<typeof chosen>): string {
    const held = apps?.find((entry) => entry.app === app)?.scopes ?? [];
    const broader = held.find((other) => other !== scope && appOsScopeSatisfied([other], scope));
    return broader
      ? `${name} can still do this through “${APP_OS_SCOPES[broader].title}”. Revoke that permission too to stop it.`
      : `${name} has to ask again before it can do this.`;
  }

  return (
    <SettingsPage>
      <Text tone="subtle">Apps you allowed to do sensitive things. After you revoke a permission, the app has to ask again.</Text>
      <Spacer size="xl" />
      {isError || hasNoComputer ? (
        <>
          {isError ? <Text accessibilityRole="alert">App permissions could not be loaded.</Text> : (
            <>
              <Text>No active computer</Text>
              <Spacer size="sm" />
              <Text tone="subtle">Select a computer to see what its apps may do.</Text>
            </>
          )}
          <Spacer size="md" />
          <Button label="Try again" variant="outline" onPress={() => void reload()} />
        </>
      ) : !apps ? <Text tone="subtle">Loading app permissions…</Text>
        : apps.length === 0 ? (
          <>
            <Text>No apps have permissions yet</Text>
            <Spacer size="sm" />
            <Text tone="subtle">When an app you built asks for a sensitive power and you allow it, it appears here.</Text>
          </>
        ) : apps.map((entry) => {
          const name = appOsDisplayName(entry.name, entry.app);
          return (
            <SettingsSection key={entry.app} name={name}>
              {entry.scopes.map((scope) => (
                <SettingsRow
                  key={scope}
                  title={APP_OS_SCOPES[scope].title}
                  detail={APP_OS_SCOPES[scope].warning}
                  detailNumberOfLines={0}
                  trailing={<Text tone="subtle">Revoke</Text>}
                  accessibilityLabel={`Revoke ${APP_OS_SCOPES[scope].title} for ${name}`}
                  onPress={() => choose({ computer, app: entry.app, name, scope })}
                />
              ))}
            </SettingsSection>
          );
        })}
      <ConfirmDialog
        visible={chosen !== null}
        title="Revoke permission?"
        message={chosen ? `${APP_OS_SCOPES[chosen.scope].title}. ${consequence(chosen)}` : ""}
        confirmLabel="Revoke permission"
        dismissAccessibilityLabel="Keep permission"
        destructive
        busy={revoke.isPending}
        error={revoke.isError ? "The permission could not be revoked. Try again." : null}
        onCancel={() => choose(null)}
        onConfirm={() => { if (chosen) revoke.mutate(chosen, { onSuccess: () => setChosen((current) => current === chosen ? null : current) }); }}
      />
    </SettingsPage>
  );
}

function SettingsSection({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <>
      <SectionLabel>{name}</SectionLabel>
      <Spacer size="md" />
      <SettingsGroup>{children}</SettingsGroup>
      <Spacer size="xl" />
    </>
  );
}
