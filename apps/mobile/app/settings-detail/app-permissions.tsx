import { useState } from "react";
import { APP_OS_SCOPES, type AppOsScope } from "@matrix-os/contracts/app-os";

import { SettingsGroup, SettingsPage, SettingsRow } from "@/components/settings/SettingsSurface";
import { Button, ConfirmDialog, SectionLabel, Spacer, Text } from "@/components/ui";
import { appPermissionName } from "@/lib/app-os-approvals";
import { useAppPermissions } from "@/lib/queries/use-app-permissions";

export default function AppPermissionsScreen() {
  const { apps, isError, reload, revoke } = useAppPermissions();
  const [chosen, setChosen] = useState<{ app: string; name: string; scope: AppOsScope } | null>(null);

  function choose(next: typeof chosen) {
    revoke.reset();
    setChosen(next);
  }

  return (
    <SettingsPage>
      <Text tone="subtle">Apps you allowed to do sensitive things. After you revoke a permission, the app has to ask again.</Text>
      <Spacer size="xl" />
      {isError ? (
        <>
          <Text accessibilityRole="alert">App permissions could not be loaded.</Text>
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
          const name = appPermissionName(entry.name);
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
                  onPress={() => choose({ app: entry.app, name, scope })}
                />
              ))}
            </SettingsSection>
          );
        })}
      <ConfirmDialog
        visible={chosen !== null}
        title="Revoke permission?"
        message={chosen ? `${APP_OS_SCOPES[chosen.scope].title}. ${chosen.name} has to ask again before it can do this.` : ""}
        confirmLabel="Revoke permission"
        dismissAccessibilityLabel="Keep permission"
        destructive
        busy={revoke.isPending}
        error={revoke.isError ? "The permission could not be revoked. Try again." : null}
        onCancel={() => choose(null)}
        onConfirm={() => { if (chosen) revoke.mutate(chosen, { onSuccess: () => setChosen(null) }); }}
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
