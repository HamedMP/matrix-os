import { useState } from "react";
import { SlackStorageNotice, useMessagingV2, WhatsAppSettingsPanel } from "@matrix-os/ui";
import { createDesktopFeatureFlagSource } from "../../support/desktop-feature-flags";
import { WHATSAPP_SETTINGS_PATH } from "@matrix-os/contracts";
import { useConnection } from "../../../stores/connection";
import { invoke } from "../../../lib/operator";
export default function MessagingSection() {
  const api = useConnection((s) => s.api);
  const userId = useConnection((s) => s.userId);
  const generation = useConnection((s) => s.authGeneration);
  const platformOrigin = useConnection((s) => s.platformHost) || null;
  const scope = JSON.stringify([userId, generation, platformOrigin]);
  const allowDevelopmentOrigin = import.meta.env.DEV;
  const [flagSource] = useState(createDesktopFeatureFlagSource);
  const messagingV2 = useMessagingV2(flagSource);
  const open = async (url: string) => {
    await invoke("shell:open-external", { url });
  };
  return (
    <>
      <h2 className="text-xl font-semibold">Messaging</h2>
      <p className="mb-6 mt-2 text-sm text-muted-foreground">
        Your own Matrix, in the apps you already use.
      </p>
      <WhatsAppSettingsPanel
        platformOrigin={platformOrigin}
        allowDevelopmentOrigin={allowDevelopmentOrigin}
        key={String(Boolean(api))}
        scope={scope}
        load={async () => {
          if (!api) throw new Error("Connection unavailable");
          return api.get(WHATSAPP_SETTINGS_PATH, { maxBytes: 4096 });
        }}
        onOpen={open}
      />
      {messagingV2 ? <SlackStorageNotice /> : null}
    </>
  );
}
