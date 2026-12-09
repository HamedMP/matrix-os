"use client";
import { useAuth } from "@clerk/nextjs";
import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ChatUsagePanel } from "@matrix-os/ui";
import { getGatewayUrl } from "@/lib/gateway";
import { currentAiCreditRuntimeSlot } from "@/lib/ai-credit-checkout";
import { isSelfHostedRuntime } from "@/lib/self-host-mode";
import { createWebChatUsageClient } from "@/lib/chat-usage-transport";

function Unavailable() {
  return <div className="matrix-agents-providers" style={{ marginTop: 24 }}><section className="matrix-ap-panel" aria-label="Chat usage">
    <h2 style={{ fontSize: 16 }}>Chat usage</h2><p>Chat usage requires a signed-in Matrix account and a connected computer.</p>
  </section></div>;
}
function subscribeRuntime(notify: () => void) {
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  navigation?.addEventListener("currententrychange", notify);
  window.addEventListener("popstate", notify);
  return () => {
    navigation?.removeEventListener("currententrychange", notify);
    window.removeEventListener("popstate", notify);
  };
}
const serverRuntime = () => null;
function currentRuntime() {
  return isSelfHostedRuntime() ? null : JSON.stringify([getGatewayUrl(), currentAiCreditRuntimeSlot()]);
}
function createIdentityAuthority() {
  let active = false;
  return { isCurrent: () => active, activate: () => { active = true; }, revoke: () => { active = false; } };
}

export function WebChatUsageSettings() {
  // Self-hosted documents have no ClerkProvider. Their authority does not satisfy this owner-only API.
  const runtime = useSyncExternalStore(subscribeRuntime, currentRuntime, serverRuntime);
  if (runtime === null) return <Unavailable />;
  return <ClerkChatUsageSettings runtime={runtime} />;
}
function ClerkChatUsageSettings({ runtime }: { runtime: string }) {
  const { isLoaded, userId, sessionId } = useAuth();
  if (!isLoaded || !userId || !sessionId) return <Unavailable />;
  const identityKey = JSON.stringify([userId, sessionId, runtime]);
  return <AuthenticatedChatUsageSettings key={identityKey} identityKey={identityKey} runtime={runtime} />;
}
function AuthenticatedChatUsageSettings({ identityKey, runtime }: { identityKey: string; runtime: string }) {
  const [authority] = useState(createIdentityAuthority);
  // Establish the new identity before the keyed panel starts its passive reads.
  useLayoutEffect(() => { authority.activate(); return () => { authority.revoke(); }; }, [authority]);
  const client = useMemo(() => createWebChatUsageClient({
    isIdentityCurrent: () => authority.isCurrent() && currentRuntime() === runtime,
  }), [authority, runtime]);
  return <ChatUsagePanel client={client} identityKey={identityKey} />;
}
