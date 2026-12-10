import { Laptop, Monitor } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button, ConfirmDialog, InfoTip, Pill, Select, SettingsRow, Switch } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import {
  fetchSystemInfo, fetchUpdateCheck, restErrorCopy, startSystemUpdate, UPDATE_CHANNELS, type SystemInfo, type UpdateChannel, type UpdateCheck,
} from "../data/rest-api";
import { STUDIO_VERSION } from "../data/rest-links";
import { computerVersion, subscribedChannel } from "../data/rest-model";
import { Card, Section, SkeletonRows } from "../parts";
import { ListRow } from "./rest-parts";

const CHANNEL_LABEL: Record<UpdateChannel, string> = { stable: "Stable", beta: "Beta", canary: "Canary", dev: "Dev" };
const CHANNEL_OPTIONS = UPDATE_CHANNELS.map((value) => ({ value, label: CHANNEL_LABEL[value] }));

/**
 * 3g.18 Settings · System (`3050:16681`): what runs where and how it updates. Live from the Main
 * computer (`/api/system/info`, `/api/system/update?channel=`); Update installs the newest release
 * on the chosen channel after a confirm. Auto-install, crash reports, data export and restart have
 * no route yet (studio-next-gaps.md, settings-rest) and show only in the Figma fixture.
 */
export function SystemPage() {
  const fixture = fixtureActive("figma");
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [channel, setChannel] = useState<UpdateChannel | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [installing, setInstalling] = useState(false);

  const checkChannel = useCallback(async (next: UpdateChannel) => {
    setChannel(next);
    setCheck(null);
    try {
      setCheck(await fetchUpdateCheck(next));
    } catch (failure: unknown) {
      console.warn("[settings] update check unavailable", failure instanceof Error ? failure.message : typeof failure);
      setCheck({ updateAvailable: false, latest: null, error: "unavailable" });
    }
  }, []);

  useEffect(() => {
    if (fixture) return;
    let live = true;
    fetchSystemInfo().then(
      (next) => {
        if (!live) return;
        setInfo(next);
        setStatus("ready");
        void checkChannel(subscribedChannel(next));
      },
      (failure: unknown) => { if (live) { setError(restErrorCopy(failure, "your computer")); setStatus("error"); } },
    );
    return () => { live = false; };
  }, [fixture, checkChannel]);

  const subscribed = subscribedChannel(info);
  const active = channel ?? subscribed;
  const view = computerVersion(info, check, active);

  const install = async () => {
    setConfirming(false);
    setInstalling(true);
    try {
      await startSystemUpdate(active);
      notify({ tone: "success", title: "Update started", body: "Your computer installs it and restarts its services. Running agents pause and resume." });
    } catch (failure: unknown) {
      notify({ tone: "error", title: "Couldn't start the update", body: restErrorCopy(failure, "your computer") });
    } finally {
      setInstalling(false);
    }
  };

  const computerLine = fixture
    ? "v2026.12.05-2277 → v2026.12.07-2291 available"
    : status === "error" ? error
      : !info ? ""
        : view.available ? `${view.installed ?? "Unknown"} → ${view.available} available`
          : check === null ? `${view.installed ?? "Unknown"} · checking…`
            : view.state === "unknown" ? `${view.installed ?? "Unknown"} · couldn't check for updates`
              : `${view.installed ?? "Unknown"} · up to date`;

  return (
    <>
      <Section title="Versions" description="Desktop and cloud update independently.">
        <Card label="Versions">
          <ListRow
            icon={Laptop}
            title="Desktop app"
            sub={fixture ? "0.1.33 · up to date" : `${STUDIO_VERSION} · ${import.meta.env.DEV ? "development build" : "this build"}`}
            trail={fixture ? <Pill tone="done">Latest</Pill> : import.meta.env.DEV ? <Pill>Dev</Pill> : null}
          />
          {!fixture && status === "loading" ? <SkeletonRows count={1} height={57} /> : (
            <ListRow
              icon={Monitor}
              title="Main computer"
              sub={computerLine}
              trail={fixture || view.available
                ? <Button size="sm" variant="primary" loading={installing} onClick={() => { if (!fixture) setConfirming(true); }}>Update</Button>
                : view.state === "latest" && check ? <Pill tone="done">Latest</Pill> : null}
            />
          )}
        </Card>
      </Section>
      <Section title="Updates" className="mt-7">
        <Card label="Updates">
          <SettingsRow
            title="Update channel"
            {...(!fixture && active !== subscribed ? { description: `Checking ${CHANNEL_LABEL[active]}. This computer stays on ${CHANNEL_LABEL[subscribed]} until you update.` } : {})}
            control={(
              <span className="flex items-center gap-2">
                {fixture ? null : <InfoTip label="About update channels">Stable is tested. Beta and Canary get changes sooner. Updating from another channel installs that release.</InfoTip>}
                <Select label="Update channel" value={fixture ? "stable" : active} options={CHANNEL_OPTIONS} disabled={!fixture && status !== "ready"} onChange={(next) => { if (!fixture) void checkChannel(next); }} />
              </span>
            )}
          />
          {fixture ? <SettingsRow title="Install cloud updates automatically" description="Security updates always install." control={<Switch label="Install cloud updates automatically" checked={false} onChange={() => undefined} />} /> : null}
        </Card>
      </Section>
      {fixture ? (
        <Section title="Diagnostics" className="mt-7">
          <Card label="Diagnostics">
            <SettingsRow title="Send crash reports" control={<Switch label="Send crash reports" checked onChange={() => undefined} />} />
            <SettingsRow title="Export my data" description="Files, chats and settings as a .zip" control={<Button size="sm" variant="outline">Export</Button>} />
            <SettingsRow title="Restart Main computer" description="Running agents pause and resume after restart." control={<Button size="sm" variant="outline">Restart</Button>} />
          </Card>
        </Section>
      ) : null}
      <ConfirmDialog
        open={confirming}
        title={`Update Main computer to ${view.available ?? "the latest release"}?`}
        description="It installs in the background and restarts Matrix services. Running agents pause and resume; files and chats stay."
        confirmLabel="Update"
        destructive={false}
        onConfirm={() => void install()}
        onCancel={() => setConfirming(false)}
      />
    </>
  );
}
