import { ExternalLink, Laptop, LogOut, Monitor } from "lucide-react";
import { useEffect, useState } from "react";
import { Avatar, Button, InfoTip, Pill } from "@matrix-os/studio-ui";
import { fixtureActive } from "@/platform/launch";
import { fetchIdentity, restErrorCopy, type Identity } from "../data/rest-api";
import { openExternal, STUDIO_VERSION, thisDeviceName, WEB_ACCOUNT_URL, WEB_DELETE_ACCOUNT_URL } from "../data/rest-links";
import { Card, Section, SkeletonRows } from "../parts";
import { CardNote, HeaderCard, ListRow } from "./rest-parts";

/** DESIGN FIXTURE (`?fixture=figma`, Figma 3g.15 `3050:14426`): the drawn account and devices. */
const FIGMA = {
  name: "Yuhan", line: "yuhan@example.com · signed in with Google",
  devices: [
    { id: "this", name: "This Mac", sub: "This device · Desktop 0.1.33", icon: Laptop, current: true },
    { id: "web", name: "Web · Chrome", sub: "Last active 2 hours ago", icon: Monitor, current: false },
    { id: "iphone", name: "iPhone", sub: "Matrix mobile · yesterday", icon: Laptop, current: false },
  ],
};

/**
 * 3g.15 Settings · Account (`3050:14426`): who is signed in, the devices on this account, sign out
 * and delete. Live: the owner from the computer (`/api/identity`) and this device. Email, sign-in
 * method, other devices and remote sign-out have no route for a Studio device bearer yet
 * (studio-next-gaps.md, settings-rest), so those rows are left out instead of faked.
 */
export function AccountPage() {
  const fixture = fixtureActive("figma");
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    if (fixture) return;
    let live = true;
    fetchIdentity().then(
      (next) => { if (live) setIdentity(next); },
      (error: unknown) => { if (live) setFailed(restErrorCopy(error, "your account")); },
    );
    return () => { live = false; };
  }, [fixture]);

  const device = thisDeviceName();
  const name = fixture ? FIGMA.name : identity?.displayName || identity?.handle || "Your account";
  const line = fixture ? FIGMA.line : identity?.handle ? `@${identity.handle} · Matrix account` : failed ?? "";
  const devices = fixture ? FIGMA.devices : [{
    id: "this", name: device.name, sub: `This device · ${device.kind === "web" ? "Web" : "Desktop"} ${STUDIO_VERSION}`,
    icon: device.kind === "web" ? Monitor : Laptop, current: true,
  }];
  const loading = !fixture && !identity && !failed;

  return (
    <>
      {loading ? (
        <div aria-hidden className="h-[74px] rounded-[12px] border border-border-default bg-surface-base" />
      ) : (
        <HeaderCard
          label="Signed-in account"
          mark={<Avatar name={name} size={40} color="violet" />}
          title={name}
          line={line}
          actions={<Button size="sm" variant="outline" icon={ExternalLink} onClick={() => openExternal(WEB_ACCOUNT_URL)}>Manage account</Button>}
        />
      )}
      <Section title="Devices" className="mt-7" action={fixture ? undefined : <InfoTip label="About devices">Other devices and remote sign-out show here once your account lists its sessions.</InfoTip>}>
        <Card label="Devices">
          {loading ? <SkeletonRows count={1} height={57} /> : null}
          {devices.map((row) => (
            <ListRow
              key={row.id}
              icon={row.icon}
              title={row.name}
              sub={row.sub}
              trail={row.current ? <Pill tone="done">This device</Pill> : <Button size="sm" variant="ghost" onClick={() => undefined}>Sign out</Button>}
            />
          ))}
          {!fixture && failed ? <CardNote>{failed}</CardNote> : null}
        </Card>
      </Section>
      <div className="mt-7 flex items-center justify-between">
        {fixture ? <Button variant="outline" icon={LogOut}>Sign out of this Mac</Button> : <span />}
        <Button variant="ghost" onClick={() => openExternal(WEB_DELETE_ACCOUNT_URL)}>Delete account…</Button>
      </div>
    </>
  );
}
