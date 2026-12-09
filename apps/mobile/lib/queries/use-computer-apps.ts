import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@clerk/clerk-expo";
import { useQuery } from "@tanstack/react-query";
import { readRuntimeWakeSignal, retryWithRuntimeWake } from "@matrix-os/contracts/runtime-lifecycle";
import { APP_GRANTS_PATH, APP_OS_CALL_PATH } from "@matrix-os/contracts/app-os";
import { fetch as streamingFetch } from "expo/fetch";

import type { MobileAppBridgeRequest } from "@/lib/app-capability-bridge";
import type { AppOsLaunch } from "@/lib/app-os-host";
import { openAppOsSocket } from "@/lib/app-os-socket";
import { readAppInstallation } from "@/lib/requests/app-installation";

import { getAppIdentity, getAppSlug } from "@/lib/apps";
import {
  createAppSession,
  fetchActiveComputer,
  fetchInstalledApps,
  mobileQueryKeys,
} from "@/lib/requests";
import { buildGatewayRequestUrl, trackRuntimeWake } from "@/lib/requests/http";
import { HOSTED_GATEWAY_URL, resolveMobileAppSessionLaunchUrl } from "@/lib/storage";

export function useComputerApps() {
  const { getToken, isLoaded, isSignedIn, userId } = useAuth();
  const authEnabled = Boolean(isLoaded && isSignedIn && userId);
  const [authorization, setAuthorization] = useState<string | undefined>();
  const activeComputer = useQuery({
    queryKey: mobileQueryKeys.activeComputer(userId ?? "signed-out"),
    enabled: authEnabled,
    queryFn: async () => {
      const token = await getToken();
      if (!token) throw new Error("Computer unavailable.");
      return fetchActiveComputer(token);
    },
  });
  const computer = activeComputer.data;
  const computerKey = computer ? `${computer.handle}:${computer.runtimeSlot}` : "none";
  const gatewayUrl = computer ? `${HOSTED_GATEWAY_URL}${computer.gatewayPath}` : null;
  const apps = useQuery({
    queryKey: mobileQueryKeys.apps(userId ?? "signed-out", computerKey),
    enabled: authEnabled && Boolean(gatewayUrl),
    refetchInterval: 10_000,
    queryFn: async () => {
      if (!gatewayUrl) throw new Error("Apps unavailable. Try again.");
      return fetchInstalledApps(getToken, gatewayUrl);
    },
  });

  useEffect(() => {
    let cancelled = false;
    if (!authEnabled) {
      setAuthorization(undefined);
      return;
    }
    void getToken().then((token) => {
      if (!cancelled) setAuthorization(token ? `Bearer ${token}` : undefined);
    }).catch(() => {
      if (!cancelled) setAuthorization(undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [authEnabled, getToken]);

  const sortedApps = useMemo(
    () => [...(apps.data ?? [])].sort((left, right) => (
      left.name.localeCompare(right.name, undefined, { sensitivity: "base" })
    )),
    [apps.data],
  );

  return {
    computer,
    apps: sortedApps,
    authorization,
    gatewayUrl,
    isPending: authEnabled && (
      activeComputer.isPending || (Boolean(computer) && apps.isPending)
    ),
    isError: activeComputer.isError || apps.isError,
  };
}

export function useComputerAppSession(slug: string, runtimeSlugHint?: string) {
  const { getToken, isLoaded, isSignedIn, userId } = useAuth();
  const authEnabled = Boolean(isLoaded && isSignedIn && userId);
  const activeComputer = useQuery({
    queryKey: mobileQueryKeys.activeComputer(userId ?? "signed-out"),
    enabled: authEnabled,
    queryFn: async () => {
      const token = await getToken();
      if (!token) throw new Error("Computer unavailable.");
      return fetchActiveComputer(token);
    },
  });
  const computer = activeComputer.data;
  const computerKey = computer ? `${computer.handle}:${computer.runtimeSlot}` : "none";
  const gatewayUrl = computer ? `${HOSTED_GATEWAY_URL}${computer.gatewayPath}` : null;
  const session = useQuery({
    queryKey: [...mobileQueryKeys.appSession(userId ?? "signed-out", computerKey, slug), runtimeSlugHint ?? "catalog"],
    enabled: authEnabled && Boolean(gatewayUrl) && Boolean(slug),
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    queryFn: async () => {
      if (!gatewayUrl) throw new Error("App session unavailable. Try again.");
      // Route/deep-link parameters are hints, never authority for app grants.
      const installed = await fetchInstalledApps(getToken, gatewayUrl);
      const matches = installed.filter(app => getAppIdentity(app) === slug
        && (runtimeSlugHint === undefined || getAppSlug(app) === runtimeSlugHint));
      if (matches.length !== 1) throw new Error("App session unavailable. Try again.");
      const runtimeSlug = getAppSlug(matches[0]);
      if (installed.filter(app => getAppSlug(app) === runtimeSlug).length !== 1) throw new Error("App session unavailable. Try again.");
      const appIdentity = getAppIdentity(matches[0]);
      const [session, described] = await Promise.all([
        createAppSession(getToken, gatewayUrl, runtimeSlug), readAppInstallation(getToken, gatewayUrl, appIdentity),
      ]);
      // Without an installation nothing is ever asked in the app's name.
      return { ...session, installation: described?.installation, appIdentity, appName: described?.name, runtimeSlug };
    },
  });

  const fetchFromApp = useCallback(async (url: string, init: RequestInit, beforeSend?: () => Promise<void>) => {
    const { signal } = init;
    if (!authEnabled || !signal) throw new Error("App request unavailable");
    // The broker's signal covers the retry wait, the fetch, and the streamed reply.
    return trackRuntimeWake((onWaiting) => retryWithRuntimeWake(
      async () => {
        const token = await getToken();
        await beforeSend?.();
        if (!token || signal.aborted) throw new Error("App request unavailable");
        return streamingFetch(url, {
          ...init,
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          signal,
          redirect: "error",
        });
      },
      async (response) => {
        const wake = await readRuntimeWakeSignal(response);
        return wake?.notForwarded ? wake : null;
      },
      { method: init.method, signal, onWaiting },
      async (response) => {
        try {
          await response.body?.cancel();
        } catch (error) {
          console.warn("[mobile-app-bridge] wake response cancellation failed", error instanceof Error ? error.name : "UnknownError");
        }
      },
    ));
  }, [authEnabled, getToken, userId]);

  const requestAppBridge = useCallback<MobileAppBridgeRequest>(async (path, init) => {
    if (!gatewayUrl || !/^\/api\/bridge\/(?:capabilities|query|ai|ai\/routes)(?:\?|$)/.test(path)) throw new Error("App request unavailable");
    return fetchFromApp(`${gatewayUrl}${path}`, init);
  }, [fetchFromApp, gatewayUrl]);

  const { appName, installation } = session.data ?? {};
  const launchAgain = session.refetch;
  const launched = Boolean(session.data);
  // Separate from the page's requests, so nothing a page sends can pick these paths.
  const appOs = useMemo<AppOsLaunch | undefined>(() => gatewayUrl && launched ? {
    computer: gatewayUrl,
    name: appName,
    installation,
    async reloaded(app, signal) {
      const current = await readAppInstallation(getToken, gatewayUrl, app, signal);
      if (current?.installation && current.installation !== installation) await launchAgain();
    },
    async request(path, init, beforeSend) {
      if (init.method !== "POST" || (path !== APP_OS_CALL_PATH && path !== APP_GRANTS_PATH)) throw new Error("App request unavailable");
      return fetchFromApp(buildGatewayRequestUrl(gatewayUrl, path), init, beforeSend);
    },
    openSocket: (app, loaded, signal) => openAppOsSocket(gatewayUrl, getToken, app, loaded, signal),
  } : undefined, [appName, fetchFromApp, gatewayUrl, getToken, installation, launchAgain, launched]);

  return {
    requestAppBridge,
    appOs,
    appIdentity: session.data?.appIdentity,
    runtimeSlug: session.data?.runtimeSlug,
    launchUrl: gatewayUrl && session.data
      ? resolveMobileAppSessionLaunchUrl(gatewayUrl, session.data.launchUrl)
      : null,
    isPending: authEnabled && (
      activeComputer.isPending || (Boolean(computer) && session.isPending)
    ),
    isError: activeComputer.isError || session.isError,
  };
}

export function installedAppSlug(app: Parameters<typeof getAppIdentity>[0]): string {
  return getAppIdentity(app);
}
