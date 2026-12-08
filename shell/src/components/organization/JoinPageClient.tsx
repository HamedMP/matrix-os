"use client";

import { useAuth, useClerk, useUser } from "@clerk/nextjs";
import type { AcceptInviteResult, InviteLanding } from "@matrix-os/contracts";
import { createFetchTeamTransport, createTeamClient, deriveJoinView, JoinCard, TeamClientError } from "@matrix-os/ui/team";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

const CODE = /^[0-9A-Za-z]{22}$/;

export function JoinPageClient({ code }: { code: string }) {
  const router = useRouter();
  const clerk = useClerk();
  const { isLoaded, isSignedIn } = useAuth();
  const { user } = useUser();
  const client = useMemo(() => createTeamClient(createFetchTeamTransport({ baseUrl: () => window.location.origin })), []);
  const [landing, setLanding] = useState<InviteLanding | "loading" | "unavailable">(CODE.test(code) ? "loading" : { state: "invalid" });
  const [result, setResult] = useState<AcceptInviteResult | null>(null);
  const [busy, setBusy] = useState(false);
  const returnPath = `/join/${code}`;

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- public invite landing read; the page has no server data and stale responses are dropped.
  useEffect(() => {
    if (!CODE.test(code)) return;
    let active = true;
    client.join.landing(code)
      .then((value) => { if (active) setLanding(value); })
      .catch((error: unknown) => {
        if (!active) return;
        setLanding(error instanceof TeamClientError && error.kind === "unavailable" ? "unavailable" : { state: "invalid" });
      });
    return () => { active = false; };
  }, [client, code]);

  // A joined member lands in Matrix; the org now shows in the switcher and Team.
  useEffect(() => {
    if (result?.status !== "joined") return;
    const timer = setTimeout(() => router.push("/"), 1_200);
    return () => clearTimeout(timer);
  }, [result, router]);

  const accept = async () => {
    setBusy(true);
    try {
      setResult(await client.join.accept(code));
    } catch (error: unknown) {
      console.warn("[team] invite acceptance failed", error instanceof Error ? error.name : "UnknownError");
      setResult({ status: "failed" });
    } finally {
      setBusy(false);
    }
  };

  const primaryEmail = user?.primaryEmailAddress?.emailAddress;
  const view = deriveJoinView({
    landing,
    signedIn: isLoaded ? Boolean(isSignedIn) : null,
    account: user ? { name: user.fullName || user.username || primaryEmail || "Your account", ...(primaryEmail ? { email: primaryEmail } : {}) } : null,
    result,
  });

  return (
    <JoinCard
      view={view}
      busy={busy}
      onSignUp={() => clerk.openSignUp({ forceRedirectUrl: returnPath, signInForceRedirectUrl: returnPath })}
      onSignIn={() => clerk.openSignIn({ forceRedirectUrl: returnPath, signUpForceRedirectUrl: returnPath })}
      onSwitchAccount={() => { void clerk.signOut({ redirectUrl: returnPath }); }}
      onAccept={() => { void accept(); }}
      onDecline={() => router.push("/")}
      onRetry={() => { void accept(); }}
      onRequestNew={async (email) => {
        try {
          await client.join.requestNew(code, email);
        } catch (error: unknown) {
          console.warn("[team] new-invite request failed", error instanceof Error ? error.name : "UnknownError");
        }
      }}
    />
  );
}
