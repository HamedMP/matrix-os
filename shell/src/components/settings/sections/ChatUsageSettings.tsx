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

/**
 * `hideWhenUnavailable`: Studio's AI usage page (Figma 3g.2 has no Chat usage block) shows the panel only when it can
 * work, like Electron; the classic Agents section keeps its explanation.
 */
export function WebChatUsageSettings({ hideWhenUnavailable = false }: { hideWhenUnavailable?: boolean } = {}) {
  // Self-hosted documents have no ClerkProvider. Their authority does not satisfy this owner-only API.
  const runtime = useSyncExternalStore(subscribeRuntime, currentRuntime, serverRuntime);
  if (runtime === null) return hideWhenUnavailable ? null : <Unavailable />;
  return <ClerkChatUsageSettings runtime={runtime} hideWhenUnavailable={hideWhenUnavailable} />;
}
function ClerkChatUsageSettings({ runtime, hideWhenUnavailable }: { runtime: string; hideWhenUnavailable: boolean }) {
  const { isLoaded, userId, sessionId } = useAuth();
  if (!isLoaded || !userId || !sessionId) return hideWhenUnavailable ? null : <Unavailable />;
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
