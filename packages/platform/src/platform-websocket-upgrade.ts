import type { RuntimeUpstream } from './substrates/types.js';

const OWNED_UPSTREAM_CONNECT_TIMEOUT_MS = 10_000;
import { buildPreviewTerminalAccess } from "./preview-terminal-access.js";
import { isPilotCohortMember, loadPilotCohortPolicy } from '@matrix-os/contracts';
import { createConnection, type Socket } from 'node:net';
import { connect as createTlsConnection } from 'node:tls';
import type { IncomingMessage, Server } from 'node:http';
import type Dockerode from 'dockerode';
import {
  MATRIX_TELEMETRY_EVENTS,
  type MatrixTelemetryEvent,
} from '@matrix-os/observability';
import type { ClerkAuth } from './clerk-auth.js';
import {
  type PlatformDB,
  type UserMachineRecord,
  getAccessibleActiveUserMachineByClerkId,
  getActiveUserMachineByHandle,
  getContainer,
  getAccessibleRunningUserMachineByClerkId,
  getRunningUserMachineByHandle,
  getUserMachine,
} from './db.js';
import { canClerkUserAccessMachine, canRouteMachineOnPreviewHost, previewHandleFromHost } from './customer-vps-preview.js';
import type { EntitlementAccessDecision } from './profile-routing.js';
import {
  getWebSocketUpgradeToken,
  isAppDomainHost,
  isCodeDomainHost,
  isSafeWebSocketUpgradePath,
  isSessionRoutedHost,
  stripWebSocketUpgradeToken,
} from './ws-upgrade.js';
import { readRuntimeSlotSelection } from './request-routing.js';
import { EDGE_SECRET_HEADER } from './session-routing-proxy.js';
import {
  buildExplicitVmWebSocketUpstreamPath,
  hasExplicitVmNativeAppStreamCapability,
  isInternalRuntimeApiPath,
  isNativeAppStreamPath,
  readExplicitVmWebSocketRoute,
  resolveAppDomainIdentity,
  type AppDomainIdentity,
} from './session-routing-identity.js';
import {
  buildPlatformWebSocketUpgradeHeaders,
  classifySessionRoutedHost,
  classifyWebSocketPath,
  getTrustedSessionRoutedWebSocketHost,
} from './session-routing-websocket.js';
import { resolveContainerEndpoint } from './container-endpoint.js';
import { describeError } from './platform-route-utils.js';
import { isRejectingWebSocketUpgrade, rejectWebSocketUpgrade, type WebSocketUpgradeRejectionStatus } from './websocket-upgrade-rejection.js';
import { createCustomerVpsPinResolver, resolveCustomerVpsTlsMode, verifyCustomerVpsPeer, type CustomerVpsTlsPolicy } from './customer-vps-tls.js';
import { loadCustomerVpsPins } from './database/user-machine-tls.js';
import { handleInternalGeminiLiveProxyUpgrade } from './gemini-live-proxy.js';
import { isCollaborationWebSocketCandidate, parseRelaySocketPath } from './collaboration/relay.js';
import type { SubstrateRegistry } from './substrates/registry.js';
import { takesOnDemandPath } from './substrates/substrate-wake.js';
import { proxyOnDemandWebSocket } from './substrates/on-demand-websocket.js';
import { APP_OS_SOCKET_PATH } from '@matrix-os/contracts/app-os';
import { apiAccessBearer, readApiAccessKeys, verifyLiveApiAccessJwt } from './api-tokens/access-keys.js';

interface PlatformWebSocketTelemetry {
  capturePlatformEvent(event: MatrixTelemetryEvent, properties: Record<string, unknown>): void;
}

interface PlatformWebSocketEnv {
  GEMINI_API_KEY?: string;
  EDGE_ROUTER_SECRET?: string;
  [key: string]: string | undefined;
}

export interface RegisterPlatformWebSocketUpgradeHandlerOpts {
  server: Server;
  app: PlatformWebSocketTelemetry;
  db: PlatformDB;
  /** The policy shared with the HTTP pool; absent, one is built from the same environment and database. */
  customerVpsTls?: CustomerVpsTlsPolicy;
  docker?: Dockerode;
  clerkAuth?: ClerkAuth;
  env: PlatformWebSocketEnv;
  platformSecret: string;
  platformJwtSecret: string;
  legacyContainerRoutingEnabled: boolean;
  codeServerPort: number;
  getRuntimeEntitlementDecision(env?: NodeJS.ProcessEnv): EntitlementAccessDecision;
  getRuntimeEntitlementDecisionForUser(
    db: PlatformDB,
    clerkUserId: string,
    env?: NodeJS.ProcessEnv,
    runtimeSlot?: string,
    provisioningClass?: string,
  ): Promise<EntitlementAccessDecision>;
  /** On-demand runtimes are woken and owned machines (spec 2707) are dialed through their substrate; absent, both are unavailable. */
  substrates?: SubstrateRegistry;
  /** S05: runtime control-stream upgrade (`/internal/collaboration/control`); handled before session routing. */
  collaborationDirect?: {
    handleUpgrade(req: IncomingMessage, socket: Socket, head: Buffer): Promise<boolean>;
    relay: { prepareSocket(input: { actorId: string; rawPath: string; incomingHeaders: IncomingMessage["headers"]; externalHost: string }): Promise<{ home: { runtimeId: string; origin: string }; upstreamPath: string; headers: string; release(): void; touch(): void; onEvict(hook: () => void): void } | null> };
  };
}

export function registerPlatformWebSocketUpgradeHandler(
  opts: RegisterPlatformWebSocketUpgradeHandlerOpts,
): void {
  const pilotCohortPolicy = loadPilotCohortPolicy(opts.env);
  const {
    server,
    app,
    db,
    docker,
    clerkAuth,
    env,
    platformSecret,
    platformJwtSecret,
    legacyContainerRoutingEnabled,
    codeServerPort,
    getRuntimeEntitlementDecision,
    getRuntimeEntitlementDecisionForUser,
    collaborationDirect,
    substrates,
  } = opts;
  const customerVpsTls = opts.customerVpsTls ?? {
    mode: resolveCustomerVpsTlsMode(),
    resolvePins: createCustomerVpsPinResolver({ load: (address) => loadCustomerVpsPins(db, address) }),
  };
  const apiAccessKeys = readApiAccessKeys(env, (error) => {
    console.warn('[platform] websocket API signing key unavailable:', describeError(error));
  });

  server.on('upgrade', async (req: IncomingMessage, socket, head) => {
    // Once the upstream has written its handshake response to the client, the client socket
    // carries a WebSocket stream and must be closed bare; before that, every refusal is an HTTP status.
    let upstreamResponded = false;
    const refuse = (status: WebSocketUpgradeRejectionStatus): void => {
      if (isRejectingWebSocketUpgrade(socket)) return;
      if (upstreamResponded) socket.destroy();
      else rejectWebSocketUpgrade(socket, status);
    };
    // S05: control-stream upgrades authenticate the enrolled runtime themselves.
    if (collaborationDirect) {
      try {
        if (await collaborationDirect.handleUpgrade(req, socket as Socket, head)) return;
      } catch (err: unknown) {
        console.warn('[platform] collaboration control upgrade failed:', describeError(err));
        refuse(503);
        return;
      }
    }
    try {
      const handledInternalGeminiLive = await handleInternalGeminiLiveProxyUpgrade({
        req,
        socket: socket as Socket,
        head,
        db,
        platformSecret,
        geminiApiKey: env.GEMINI_API_KEY ?? '',
      });
      if (handledInternalGeminiLive) return;
    } catch (err: unknown) {
      console.warn('[platform] internal Gemini Live proxy failed:', describeError(err));
      app.capturePlatformEvent(MATRIX_TELEMETRY_EVENTS.PLATFORM_WS_UPSTREAM_FAILED, {
        pathClass: 'internal-gemini-live',
        errorKind: err instanceof Error ? err.name : typeof err,
      });
      refuse(503);
      return;
    }

    const path = req.url ?? '/';
    const host = getTrustedSessionRoutedWebSocketHost(
      req.headers.host,
      req.headers['x-forwarded-host'],
      req.headers[EDGE_SECRET_HEADER],
      env.EDGE_ROUTER_SECRET,
      path,
    );
    if (!isSessionRoutedHost(host) || isInternalRuntimeApiPath(path.split('?', 1)[0] ?? '/')) {
      refuse(404);
      return;
    }
    const isCodeDomain = isCodeDomainHost(host);
    const isAppDomain = isAppDomainHost(host);
    const previewHostHandle = previewHandleFromHost(host);
    const isCollaborationCandidate = isCollaborationWebSocketCandidate(path);
    // S05: direct sockets are relayed as bytes; the home verifies the ticket in the first frame.
    const isDirectSocket = isAppDomain && Boolean(collaborationDirect) && Boolean(parseRelaySocketPath(path));
    if (isCollaborationCandidate && !isDirectSocket) {
      refuse(404);
      return;
    }
    const hostClass = classifySessionRoutedHost(host);
    const explicitVmRoute = isAppDomain ? readExplicitVmWebSocketRoute(path) : null;
    let webSocketProxyPath = explicitVmRoute
      ? buildExplicitVmWebSocketUpstreamPath(path)
      : path;
    const pathClass = classifyWebSocketPath(webSocketProxyPath);
    if (isAppDomain && path.startsWith('/vm/') && !explicitVmRoute) {
      refuse(404);
      return;
    }
    if (
      explicitVmRoute
      && isNativeAppStreamPath(explicitVmRoute.upstreamPath)
      && !hasExplicitVmNativeAppStreamCapability(req.method ?? '', explicitVmRoute)
    ) {
      refuse(403);
      return;
    }

    const runtimeSelection = readRuntimeSlotSelection(webSocketProxyPath);
    const requestRuntimeSlot = previewHostHandle ?? explicitVmRoute?.runtimeSlot ?? runtimeSelection.slot;
    const wsToken = getWebSocketUpgradeToken(webSocketProxyPath);
    const appOsUpgrade = req.method === 'GET' && explicitVmRoute?.upstreamPath === APP_OS_SOCKET_PATH;
    const useQueryCredential = appOsUpgrade && wsToken !== null;
    const scopedBearer = apiAccessBearer(wsToken === null ? req.headers.authorization : `Bearer ${wsToken}`);
    if (scopedBearer && !appOsUpgrade) {
      refuse(401);
      return;
    }

    let accessClaims;
    let identity: AppDomainIdentity | null;
    try {
      if (scopedBearer && explicitVmRoute) {
        accessClaims = await verifyLiveApiAccessJwt(db, scopedBearer, apiAccessKeys);
        identity = accessClaims ? { handle: explicitVmRoute.handle, userId: accessClaims.sub, source: 'auth' } : null;
      } else {
        identity = await resolveAppDomainIdentity({
          // A supplied App OS query credential is the only credential for this upgrade.
          authHeader: useQueryCredential ? undefined : req.headers.authorization,
          cookieHeader: useQueryCredential ? undefined : req.headers.cookie,
          clerkAuth,
          db,
          platformJwtSecret,
          legacyContainerRoutingEnabled,
          allowUnroutedClerkIdentity: Boolean(explicitVmRoute),
          requestedHandle: explicitVmRoute?.handle ?? previewHostHandle ?? undefined,
          runtimeSlot: requestRuntimeSlot,
          wsToken,
          clerkPrincipalOnly: isDirectSocket,
        });
      }
      if (
        !identity
        && explicitVmRoute
        && hasExplicitVmNativeAppStreamCapability(req.method ?? '', explicitVmRoute)
      ) {
        identity = {
          handle: explicitVmRoute.handle,
          userId: '',
          source: 'static-route',
        };
      }
    } catch (err: unknown) {
      console.warn(
        `[platform] websocket auth failed host=${host} pathClass=${pathClass} error=${describeError(err)}`,
      );
      app.capturePlatformEvent(MATRIX_TELEMETRY_EVENTS.PLATFORM_WS_AUTH_FAILED, {
        hostClass,
        pathClass,
        runtimeSlot: requestRuntimeSlot,
        hasToken: Boolean(wsToken),
        hasCookie: Boolean(req.headers.cookie),
        errorKind: err instanceof Error ? err.name : typeof err,
      });
      refuse(503);
      return;
    }
    if (!identity) {
      console.warn(`[platform] websocket unauthenticated host=${host} pathClass=${pathClass} hasCookie=${Boolean(req.headers.cookie)} hasToken=${Boolean(wsToken)}`);
      app.capturePlatformEvent(MATRIX_TELEMETRY_EVENTS.PLATFORM_WS_UNAUTHENTICATED, {
        hostClass,
        pathClass,
        runtimeSlot: requestRuntimeSlot,
        hasToken: Boolean(wsToken),
        hasCookie: Boolean(req.headers.cookie),
      });
      refuse(401);
      return;
    }

    if (pilotCohortPolicy.status !== 'disabled'
      && !(identity.source === 'static-route' && explicitVmRoute
        && hasExplicitVmNativeAppStreamCapability(req.method ?? '', explicitVmRoute))
      && !isPilotCohortMember(pilotCohortPolicy, identity.userId)) {
      refuse(pilotCohortPolicy.status === 'invalid' ? 503 : 403);
      return;
    }

    let directUpgrade: Awaited<ReturnType<NonNullable<typeof collaborationDirect>["relay"]["prepareSocket"]>> | undefined;
    let runtimeSlot = identity.runtimeSlot ?? requestRuntimeSlot;
    let requestedActiveMachine: UserMachineRecord | undefined;
    let runningMachine: UserMachineRecord | undefined;
    if (isDirectSocket) {
      if (!identity.userId) {
        refuse(401);
        return;
      }
      let authorityMachine: UserMachineRecord | undefined;
      try {
        directUpgrade = await collaborationDirect!.relay.prepareSocket({ actorId: identity.userId, rawPath: path, incomingHeaders: req.headers, externalHost: host }) ?? undefined;
        const machineId = directUpgrade ? parseCollaborationRuntimeId(directUpgrade.home.runtimeId.replace(/^vps-/, "vps:")) : null;
        authorityMachine = machineId ? await getUserMachine(db, machineId) : undefined;
      } catch (err: unknown) {
        // Every failure on this branch settles here: the socket is destroyed, never left open.
        console.warn(`[platform] collaboration direct socket preparation failed error=${describeError(err)}`);
        directUpgrade?.release();
        directUpgrade = undefined;
        refuse(503);
        return;
      }
      if (!directUpgrade || !authorityMachine || authorityMachine.status !== 'running' || !authorityMachine.publicIPv4) {
        directUpgrade?.release();
        refuse(404);
        return;
      }
      socket.once('close', directUpgrade.release);
      // Idle eviction: traffic in either direction keeps the reservation; a swept one destroys the socket.
      socket.on('data', directUpgrade.touch);
      directUpgrade.onEvict(() => { refuse(503); });
      runningMachine = authorityMachine;
      runtimeSlot = authorityMachine.runtimeSlot;
      webSocketProxyPath = directUpgrade.upstreamPath;
    } else if (explicitVmRoute) {
      // A sleeping on-demand runtime is not running yet; the owner's upgrade below may wake it.
      const explicitSlot = explicitVmRoute.runtimeSlot ?? (
        accessClaims && runtimeSelection.source === 'query' ? requestRuntimeSlot : undefined
      );
      const explicitMachine = await getRunningUserMachineByHandle(db, explicitVmRoute.handle, explicitSlot)
        ?? await getActiveUserMachineByHandle(db, explicitVmRoute.handle, explicitSlot)
          .then((machine) => (machine && takesOnDemandPath(machine) ? machine : undefined));
      if (!explicitMachine || !canRouteMachineOnPreviewHost(host, explicitMachine)
        || (accessClaims
          ? explicitMachine.clerkUserId !== accessClaims.sub
          : identity.userId && !canClerkUserAccessMachine(explicitMachine, identity.userId))) {
        refuse(404);
        return;
      }
      if (accessClaims?.cmp && !accessClaims.cmp.includes(explicitMachine.runtimeSlot)) {
        refuse(403);
        return;
      }
      runningMachine = explicitMachine;
    } else {
      runningMachine = identity.userId
        ? await getAccessibleRunningUserMachineByClerkId(db, identity.userId, runtimeSlot)
        : await getRunningUserMachineByHandle(db, identity.handle);
    }
    if (!runningMachine && identity.userId) {
      requestedActiveMachine = await getAccessibleActiveUserMachineByClerkId(db, identity.userId, runtimeSlot);
      if (requestedActiveMachine && takesOnDemandPath(requestedActiveMachine)) {
        runningMachine = requestedActiveMachine;
      } else if (!requestedActiveMachine) {
        const handleMachine = await getRunningUserMachineByHandle(db, identity.handle);
        if (handleMachine && canClerkUserAccessMachine(handleMachine, identity.userId)) {
          runningMachine = handleMachine;
        }
      }
    }
    if (runningMachine) {
      runtimeSlot = runningMachine.runtimeSlot;
    }
    if ((runningMachine && !canRouteMachineOnPreviewHost(host, runningMachine))
      || (requestedActiveMachine && !canRouteMachineOnPreviewHost(host, requestedActiveMachine))) {
      refuse(404);
      return;
    }
    if (previewHandleFromHost(host) && !runningMachine) {
      refuse(404);
      return;
    }
    const record = legacyContainerRoutingEnabled
      ? await getContainer(db, identity.handle)
      : undefined;
    if (!runningMachine && !record) { refuse(404); return; }
    if (pilotCohortPolicy.status === 'enabled' && !identity.userId
      && !isPilotCohortMember(pilotCohortPolicy, runningMachine?.clerkUserId ?? record?.clerkUserId)) {
      refuse(403);
      return;
    }
    const entitlement = runningMachine
      ? await getRuntimeEntitlementDecisionForUser(
        db,
        runningMachine.clerkUserId,
        env,
        runningMachine.runtimeSlot,
        runningMachine.provisioningClass,
      )
      : requestedActiveMachine
        ? await getRuntimeEntitlementDecisionForUser(
          db,
          requestedActiveMachine.clerkUserId,
          env,
          requestedActiveMachine.runtimeSlot,
          requestedActiveMachine.provisioningClass,
        )
        : getRuntimeEntitlementDecision(env);
    let activeUpstream: Socket | null = null;
    // A relayed socket is a pair. `socket.destroy()` emits `close`, not `error`, so relay
    // eviction and the shutdown drain reached only the client half; both events now tear
    // down the upstream connection to the home. `destroy()` is idempotent.
    let upstreamDisposed = false;
    const destroyUpstream = () => {
      upstreamDisposed = true;
      activeUpstream?.destroy();
      activeUpstream = null;
    };
    socket.on('error', destroyUpstream);
    socket.on('close', destroyUpstream);
    /**
     * Adopts a freshly connected upstream, or refuses it. A connection dialled before the
     * client half went away can still complete afterwards -- relay eviction, the shutdown
     * drain or any other teardown -- and a dead pair must never take ownership of it, or it
     * outlives the relay with nothing left to close it. Refusing destroys it unspoken-to;
     * the client socket's single `close` still releases the reservation exactly once.
     */
    const adoptUpstream = (upstream: Socket): boolean => {
      if (upstreamDisposed || socket.destroyed) {
        upstream.destroy();
        return false;
      }
      activeUpstream = upstream;
      return true;
    };

    const buildUpgradeHeaders = (handle: string, includePlatformProof: boolean, ownedUpstream?: RuntimeUpstream): string => (
      directUpgrade
        ? directUpgrade.headers
        : buildPlatformWebSocketUpgradeHeaders({
        incomingHeaders: req.headers,
        externalHost: host,
        handle,
        ...(ownedUpstream && runningMachine ? { machine: runningMachine, upstreamHeaders: ownedUpstream.headers } : {}),
        userId: identity.userId,
        platformSecret,
        scopedBearer,
        includePlatformProof: includePlatformProof && !scopedBearer && identity.source !== 'static-route',
        isCodeDomain,
        previewTerminalAccess: runningMachine && !scopedBearer && identity.source !== 'static-route'
          ? buildPreviewTerminalAccess({ machine: runningMachine, actorId: identity.userId,
              path: new URL(webSocketProxyPath, 'https://app.matrix-os.com').pathname, platformSecret })
          : undefined,
      })
    );

    const writeUpgradeRequest = (
      upstream: Socket,
      upstreamHostHeader: string,
      headers: string,
    ): void => {
      if (!isSafeWebSocketUpgradePath(webSocketProxyPath)) {
        refuse(400);
        upstream.destroy();
        return;
      }
      const upstreamPath = stripWebSocketUpgradeToken(webSocketProxyPath);
      upstream.write(
        `${req.method} ${upstreamPath} HTTP/1.1\r\nHost: ${upstreamHostHeader}\r\n${headers}\r\n\r\n`,
      );
      if (head.length > 0) upstream.write(head);

      upstream.once('data', () => { upstreamResponded = true; });
      if (directUpgrade) upstream.on('data', directUpgrade.touch);
      // The reverse direction: an upstream that closes or errors takes the client half
      // with it, so a teardown starting on either side releases the reservation exactly
      // once through the client socket's single `close`.
      upstream.on('close', () => refuse(502));
      upstream.pipe(socket);
      socket.pipe(upstream);
    };

    if (runningMachine) {
      if (!entitlement.runtimeProxyAllowed) {
        console.warn(
          `[platform] websocket runtime proxy denied by entitlement handle=${runningMachine.handle} pathClass=${pathClass}`,
        );
        app.capturePlatformEvent(MATRIX_TELEMETRY_EVENTS.PLATFORM_WS_ENTITLEMENT_DENIED, {
          handle: runningMachine.handle,
          runtimeSlot,
          pathClass,
        });
        refuse(403);
        return;
      }
      if (runningMachine.substrate === 'owned') {
        const ownedMachine = runningMachine;
        const resolution = substrates?.resolveUpstream(ownedMachine, { path: webSocketProxyPath });
        if (isCodeDomain || directUpgrade || !resolution || resolution.kind !== 'upstream') {
          refuse(503);
          return;
        }
        const ownedHost = resolution.upstream.hostHeader;
        const headers = buildUpgradeHeaders(ownedMachine.handle, true, resolution.upstream);
        const upstream = createTlsConnection({ host: ownedHost, port: 443, servername: ownedHost, rejectUnauthorized: true }, () => {
          clearTimeout(connectDeadline);
          if (!adoptUpstream(upstream)) return;
          writeUpgradeRequest(upstream, ownedHost, headers);
        });
        // The tunnel dial has a deadline, and a client that leaves while it is
        // still pending takes the half-open upstream with it.
        const connectDeadline = setTimeout(() => upstream.destroy(new Error('owned upstream connect timeout')),
          OWNED_UPSTREAM_CONNECT_TIMEOUT_MS);
        connectDeadline.unref?.();
        const abandon = () => { clearTimeout(connectDeadline); if (activeUpstream !== upstream) upstream.destroy(); };
        socket.once('close', abandon);
        upstream.once('close', () => { clearTimeout(connectDeadline); socket.off('close', abandon); });
        upstream.on('error', (err) => {
          upstream.destroy();
          console.warn(`[platform] websocket owned upstream failed handle=${ownedMachine.handle} pathClass=${pathClass} error=${describeError(err)}`);
          refuse(502);
        });
        return;
      }
      if (runningMachine.substrate !== 'vps') {
        await proxyOnDemandWebSocket({ db, substrates, machine: runningMachine, identity, req, socket: socket as Socket, head,
          proxyPath: webSocketProxyPath, buildForwardedHeaders: (machine) => buildUpgradeHeaders(machine.handle, true),
          refuse, adoptUpstream, onResponded: () => { upstreamResponded = true; } });
        return;
      }
      if (!runningMachine.publicIPv4) {
        console.warn(
          `[platform] websocket runtime proxy missing upstream address handle=${runningMachine.handle} pathClass=${pathClass}`,
        );
        refuse(503);
        return;
      }
      const vpsAddress = runningMachine.publicIPv4;
      const upstreamHostHeader = isCodeDomain ? host : 'app.matrix-os.com';
      const headers = buildUpgradeHeaders(runningMachine.handle, true);
      const upstreamServerName = upstreamHostHeader.split(':')[0] ?? upstreamHostHeader;
      const upstream = createTlsConnection({
        host: vpsAddress,
        port: 443,
        servername: upstreamServerName,
        rejectUnauthorized: customerVpsTls.mode === 'ca',
      }, () => {
        const proceed = (): void => {
          if (!adoptUpstream(upstream)) return;
          writeUpgradeRequest(upstream, upstreamHostHeader, headers);
        };
        const verified = verifyCustomerVpsPeer(upstream, vpsAddress, customerVpsTls);
        if (customerVpsTls.mode !== 'enforce') { proceed(); return; }
        // Nothing, including the session headers, is written before the peer is verified.
        verified.then(() => { if (upstream.destroyed) refuse(502); else proceed(); })
          .catch((error: unknown) => {
            // A home that already closed emits no further error, so answer here too.
            if (!upstream.destroyed) upstream.destroy(error instanceof Error ? error : new Error('identity check failed'));
            refuse(502);
          });
      });
      upstream.on('error', (err) => {
        upstream.destroy();
        console.warn(
          `[platform] websocket vps upstream failed handle=${runningMachine.handle} host=${runningMachine.publicIPv4} pathClass=${pathClass} error=${describeError(err)}`,
        );
        app.capturePlatformEvent(MATRIX_TELEMETRY_EVENTS.PLATFORM_WS_UPSTREAM_FAILED, {
          handle: runningMachine.handle,
          runtimeSlot,
          pathClass,
          errorKind: err instanceof Error ? err.name : typeof err,
        });
        refuse(502);
      });
      return;
    }

    if (!record) { refuse(404); return; }
    if (!entitlement.runtimeProxyAllowed) {
      console.warn(
        `[platform] websocket legacy container proxy denied by entitlement handle=${record.handle} pathClass=${pathClass}`,
      );
      refuse(403);
      return;
    }
    const connectUpstream = async (attempt: number): Promise<void> => {
      const endpoint = await resolveContainerEndpoint(docker, db, record.handle, record.containerId);
      if (!endpoint) {
        console.warn(
          `[platform] websocket upstream unresolved handle=${record.handle} attempt=${attempt + 1} pathClass=${pathClass}`,
        );
        refuse(502);
        return;
      }

      let connected = false;
      const targetPort = isCodeDomain ? codeServerPort : 4000;
      const upstream = createConnection({ host: endpoint.host, port: targetPort }, () => {
        connected = true;
        if (!adoptUpstream(upstream)) return;
        const upstreamHostHeader = isCodeDomain ? host : `${endpoint.host}:${targetPort}`;
        writeUpgradeRequest(
          upstream,
          upstreamHostHeader,
          buildUpgradeHeaders(record.handle, !isCodeDomain),
        );
      });

      upstream.on('error', (err) => {
        upstream.destroy();
        console.warn(
          `[platform] websocket upstream failed handle=${record.handle} attempt=${attempt + 1} host=${endpoint.host} source=${endpoint.source} containerId=${endpoint.containerId ?? 'null'} pathClass=${pathClass} error=${describeError(err)}`,
        );
        if (!connected && attempt === 0 && !socket.destroyed) {
          void connectUpstream(attempt + 1).catch((retryErr) => {
            console.error('[platform] websocket upstream retry fatal error:', describeError(retryErr));
            refuse(502);
          });
          return;
        }
        refuse(502);
      });
    };

    void connectUpstream(0).catch((err) => {
      console.error('[platform] websocket upstream fatal error:', describeError(err));
      refuse(502);
    });
  });
}

function parseCollaborationRuntimeId(runtimeId: string): string | null {
  const match = /^vps:([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.exec(runtimeId);
  return match?.[1] ?? null;
}
