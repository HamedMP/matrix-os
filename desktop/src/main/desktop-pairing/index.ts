import { sign, type KeyObject } from "node:crypto";
import { desktopPairingProofMessage } from "@matrix-os/contracts";
import type { BaseWindow } from "electron";
import { showMacActivityDialog } from "../mac-activity/dialog";
import { createMacActionPairing, type MacActionPairing } from "./action";
import { createPairingKeyStore, type KeyScope, type PairingSafeStorage } from "./key-store";
import { createLinkPairingTransport, createPairingTransport, matchingPairingState, type PairingAuth, type PairingState } from "./transport";

interface DesktopPairingOptions {
  auth: PairingAuth;
  safeStorage: PairingSafeStorage;
  userData: string;
  window: () => BaseWindow | null;
  fetchFn?: typeof fetch;
  /** Which device this is; macOS also offers Chat Full Access for Mac Verification. */
  platform?: NodeJS.Platform;
  /** Whether this build has a local terminal backend it can share through Desktop Link. */
  desktopLinkAvailable: boolean;
  /** After a pairing commits: the desktop link (spec 2716) connects. */
  onPaired?(runtimeSlot: string): void;
  /** As the owner confirms Disconnect, before the request: the desktop link closes first. */
  onDisconnecting?(runtimeSlot: string): void;
  /** As the owner confirms Full Access revocation, before the record is removed. */
  onLinkFullAccessRevoking?(scope: DesktopLinkGrantScope): void;
}

/** The paired device's identity for the desktop link (spec 2716). */
export interface PairedLinkIdentity {
  origin: string;
  ownerId: string;
  runtimeSlot: string;
  machineId: string;
  deviceId: string;
  revision: number;
  privateKey: KeyObject;
}

/** The saved Desktop Link Full Access grant is scoped to the paired runtime. */
export type DesktopLinkGrantScope = Pick<PairedLinkIdentity, "origin" | "ownerId" | "runtimeSlot">;

/** What the dialogs call this device. */
export function pairingDeviceNoun(platform: NodeJS.Platform): string {
  return platform === "darwin" ? "Mac" : platform === "win32" ? "PC" : "desktop";
}

const ALLOW_LINK_FULL_ACCESS = "Allow Desktop Link Full Access";
const REVOKE_LINK_FULL_ACCESS = "Revoke Desktop Link Full Access";
const MAX_PENDING_LINK_REVOCATIONS = 64;
const MAX_LINK_CONSENT_READS = 64;

function linkConsentScope({ ownerId, origin, runtimeSlot }: DesktopLinkGrantScope): string {
  return JSON.stringify([ownerId, origin, runtimeSlot]);
}

export function createDesktopPairing(options: DesktopPairingOptions) {
  const keys = createPairingKeyStore(options.userData, options.safeStorage);
  const platform = options.platform ?? process.platform;
  const noun = pairingDeviceNoun(platform);
  // Chat Full Access is for Mac Verification, which only macOS runs.
  const fetchFn = options.fetchFn ?? fetch;
  let pendingRevocation: KeyScope | undefined;
  let consentGeneration = 0;
  // Only failed or in-progress removals stay here; evicting one would let its grant resume.
  const pendingLinkRevocations = new Set<string>();
  const linkConsentReads = new Set<{ scope: string; revoked: boolean }>();
  async function hasChatFullAccess(scope: KeyScope, state: PairingState) {
    if (pendingRevocation) return false;
    const generation = consentGeneration;
    try {
      return await keys.hasChatFullAccess(scope, state) && !pendingRevocation && generation === consentGeneration;
    } catch (error: unknown) {
      console.warn("[desktop-pairing] Chat Full Access consent unavailable", error instanceof Error ? error.name : "Error");
      return false;
    }
  }
  const actions = createMacActionPairing({ auth: options.auth, keys, fetchFn, hasChatFullAccess });
  let active: AbortController | undefined;
  let disconnectingSlot: string | undefined;
  const acquireActionPairing: MacActionPairing = async (operation, signal) =>
    disconnectingSlot === "primary" ? null : actions.acquire(operation, signal);
  const acquireFullAccessPairing: MacActionPairing = async (operation, signal) =>
    disconnectingSlot === "primary" || pendingRevocation ? null : actions.acquireFullAccess(operation, signal);

  function show(message: string, signal: AbortSignal, detail?: string) {
    return showMacActivityDialog(options.window(), {
      title: "Matrix", type: "info", message, detail, buttons: ["OK"], signal,
    });
  }

  async function run(signal: AbortSignal) {
    const unavailable = () => show("Desktop Link is unavailable in this build.", signal);
    const transport = createPairingTransport(options.auth, fetchFn, signal);
    if (!transport) {
      if (platform === "darwin" || options.desktopLinkAvailable) {
        await show(`Select your Main or an enrolled owned Computer to manage ${noun} pairing.`, signal);
      } else {
        await unavailable();
      }
      return;
    }
    const { origin, ownerId, runtimeSlot } = transport;
    const scope = { origin, ownerId, runtimeSlot };
    const offersFullAccess = platform === "darwin" && runtimeSlot === "primary";
    const canPair = offersFullAccess || options.desktopLinkAvailable;
    const computer = runtimeSlot === "primary" ? origin : `${runtimeSlot} at ${origin}`;
    const initialState = canPair ? await transport.read() : null;
    const existing = await keys.load(scope);
    transport.assertCurrent();
    if (!canPair && !existing) {
      await unavailable();
      return;
    }
    const state = initialState ?? await transport.read();
    transport.assertCurrent();
    if (!canPair && !state.deviceId) {
      await unavailable();
      return;
    }
    if (state.deviceId && state.deviceId !== existing?.deviceId) {
      await show(`Another ${noun} is paired to this Computer.`, signal);
      return;
    }

    const paired = state.deviceId !== null;
    const fullAccess = paired && await hasChatFullAccess(scope, state);
    transport.assertCurrent();
    const retryRevocation = offersFullAccess && pendingRevocation?.origin === origin && pendingRevocation.ownerId === ownerId;
    const fullAccessDetail = !offersFullAccess
      ? options.desktopLinkAvailable
        ? `Your Matrix computer can then reach this ${noun} over its desktop link. You can disconnect at any time.`
        : "Desktop Link is unavailable in this build. You can disconnect this pairing."
      : pendingRevocation
        ? "Chat Full Access is blocked on this Mac while a previous revocation needs attention."
        : "Chats set to Full Access can run Mac Verification on this Mac without asking each time. You can revoke this permission in Mac Pairing.";
    const inventoryDetail = platform === "darwin" && options.desktopLinkAvailable
      ? " While Desktop Link is on, your private Chat can list computer names and connection states from this desktop." : "";
    const buttons = paired ? ["Done", `Disconnect This ${noun}`] : ["Cancel", `Pair This ${noun}`];
    if (!offersFullAccess) {
      // No Full Access choice off macOS.
    } else if (retryRevocation) buttons.push("Retry Chat Full Access Revocation");
    else if (!pendingRevocation) buttons.push(paired
      ? fullAccess ? "Revoke Chat Full Access" : "Allow Chat Full Access"
      : "Pair and Allow Chat Full Access");
    // Desktop link Full Access (spec 2716, D2): starts, screenshots and other terminals without asking each time.
    const linkScope = linkConsentScope(scope);
    const linkFullAccess = paired && options.desktopLinkAvailable && await hasLinkFullAccess(scope, state);
    transport.assertCurrent();
    const retryLinkRevocation = pendingLinkRevocations.has(linkScope);
    const canManageLinkGrant = retryLinkRevocation || pendingLinkRevocations.size < MAX_PENDING_LINK_REVOCATIONS;
    let linkDetail = "";
    if (options.desktopLinkAvailable) {
      if (paired && canManageLinkGrant) buttons.push(linkFullAccess || retryLinkRevocation ? REVOKE_LINK_FULL_ACCESS : ALLOW_LINK_FULL_ACCESS);
      linkDetail = " Your computer asks here before it starts a terminal, opens one you started, or takes a screenshot."
        + " Full Access would let anything running on your computer, its agents included, do that without asking.";
      if (linkFullAccess) {
        linkDetail = " Desktop Link Full Access is allowed: your computer starts terminals, opens your other terminals and takes screenshots here without asking.";
      } else if (retryLinkRevocation) {
        linkDetail = " Desktop Link Full Access remains blocked here while its previous revocation needs attention.";
      } else if (!canManageLinkGrant) {
        linkDetail = " Desktop Link Full Access is unavailable while previous revocations need attention.";
      }
    }
    const { response } = await showMacActivityDialog(options.window(), {
      title: "Matrix",
      type: "question",
      message: paired ? `This ${noun} is paired.` : `Pair this ${noun}?`,
      detail: paired
        ? `Paired with ${computer}. ${fullAccess ? "Chat Full Access is allowed. " : ""}${fullAccessDetail}${linkDetail}${inventoryDetail}`
        : `Pair this ${noun} with ${computer}. ${fullAccessDetail}${inventoryDetail}`,
      buttons,
      defaultId: 0,
      cancelId: 0,
      signal,
    });
    transport.assertCurrent();
    if (buttons[response] === ALLOW_LINK_FULL_ACCESS) {
      if (!matchingPairingState(await transport.read(), state)) throw new Error("Pairing changed during approval");
      await keys.allowLinkFullAccess(scope, state, signal, transport.assertCurrent);
      await show("Desktop Link Full Access is allowed.", signal);
      return;
    }
    if (buttons[response] === REVOKE_LINK_FULL_ACCESS && state.deviceId) {
      pendingLinkRevocations.add(linkScope);
      for (const read of linkConsentReads) if (read.scope === linkScope) read.revoked = true;
      notify(() => options.onLinkFullAccessRevoking?.(scope));
      try {
        await keys.revokeLinkFullAccess(scope);
      } catch (error: unknown) {
        console.warn("[desktop-pairing] could not revoke Desktop Link Full Access", error instanceof Error ? error.name : "Error");
        await show("Desktop Link Full Access could not be revoked.", signal, "Open pairing again to retry saving the revocation.");
        return;
      }
      pendingLinkRevocations.delete(linkScope);
      await show("Desktop Link Full Access is revoked.", signal, "Connections using Full Access were closed. New actions without individual approval will ask again.");
      return;
    }
    if ((response !== 1 && response !== 2) || !buttons[response]) return;
    if (response === 2 && (fullAccess || retryRevocation)) {
      pendingRevocation = scope;
      consentGeneration += 1;
      actions.revokeFullAccess();
      try {
        await keys.revokeChatFullAccess(scope);
      } catch (error: unknown) {
        console.warn("[desktop-pairing] could not revoke Chat Full Access", error instanceof Error ? error.name : "Error");
        await show("Chat Full Access could not be revoked.", signal, "Try again in Mac Pairing or disconnect this Mac.");
        return;
      }
      pendingRevocation = undefined;
      await show("Chat Full Access is revoked.", signal);
      return;
    }
    if (offersFullAccess && paired && response === 2) {
      if (!matchingPairingState(await transport.read(), state)) throw new Error("Pairing changed during approval");
      await keys.allowChatFullAccess(scope, state, signal, transport.assertCurrent);
      await show("Chat Full Access is allowed for Mac Verification.", signal);
      return;
    }

    const verifyMutation = async (mutate: () => Promise<PairingState>, deviceId: string | null) => {
      const expected = { ...state, deviceId, revision: state.revision + 1 };
      try {
        if (matchingPairingState(await mutate(), expected)) return expected;
      } catch (error: unknown) {
        if (signal.aborted) throw error;
        transport.assertCurrent();
      }
      // Only a fresh read can reconcile a lost or malformed mutation reply.
      // Automatic resubmission is never safe after the request crossed the wire.
      if (!matchingPairingState(await transport.read(), expected)) throw new Error("Pairing outcome unconfirmed");
      return expected;
    };

    const deviceId = state.deviceId;
    if (deviceId !== null) {
      disconnectingSlot = runtimeSlot;
      if (runtimeSlot === "primary") actions.revokeAll();
      notify(() => options.onDisconnecting?.(runtimeSlot));
      try {
        if (!matchingPairingState(await transport.read(), state)) throw new Error("Pairing changed during approval");
        await verifyMutation(() => transport.revoke({ ...state, deviceId }), null);
        if (retryRevocation) pendingRevocation = undefined;
      } finally {
        disconnectingSlot = undefined;
      }
      await show(`This ${noun} is disconnected.`, signal);
      return;
    }

    const key = existing ?? await keys.loadOrCreate(scope, signal);
    const challenge = await transport.challenge(key.deviceId, state.revision);
    if (challenge.machineId !== state.machineId || challenge.deviceId !== key.deviceId
        || challenge.revision !== state.revision || challenge.expiresAt <= Date.now()) {
      throw new Error("Pairing challenge changed");
    }
    const proof = desktopPairingProofMessage({ ownerId, machineId: state.machineId, deviceId: key.deviceId,
      revision: state.revision, nonce: challenge.nonce });
    const signature = sign(null, Buffer.from(proof), key.privateKey).toString("base64url");
    const enrolled = await verifyMutation(
      () => transport.pair({ nonce: challenge.nonce, publicKey: key.publicKey, signature }),
      key.deviceId,
    );
    if (options.desktopLinkAvailable) notify(() => options.onPaired?.(runtimeSlot));
    if (offersFullAccess && response === 2) {
      try {
        await keys.allowChatFullAccess(scope, enrolled, signal, transport.assertCurrent);
      } catch (error: unknown) {
        if (signal.aborted) throw error;
        transport.assertCurrent();
        console.warn("[desktop-pairing] could not save Chat Full Access", error instanceof Error ? error.name : "Error");
        await show(`This ${noun} is paired.`, signal, "Chat Full Access could not be saved. Try again in Mac Pairing.");
        return;
      }
    }
    await show(`This ${noun} is paired.`, signal);
  }

  /** Desktop link Full Access for exactly this pairing; an unreadable record is no consent. */
  async function hasLinkFullAccess(scope: DesktopLinkGrantScope, state: PairingState): Promise<boolean> {
    const read = { scope: linkConsentScope(scope), revoked: false };
    if (pendingLinkRevocations.has(read.scope) || pendingLinkRevocations.size >= MAX_PENDING_LINK_REVOCATIONS
      || linkConsentReads.size >= MAX_LINK_CONSENT_READS) return false;
    linkConsentReads.add(read);
    try {
      return await keys.hasLinkFullAccess(scope, state) && !read.revoked;
    } catch (error: unknown) {
      console.warn("[desktop-pairing] desktop link Full Access unavailable", error instanceof Error ? error.name : "Error");
      return false;
    } finally {
      linkConsentReads.delete(read);
    }
  }

  function notify(hook: (() => void) | undefined) {
    try {
      hook?.();
    } catch (error: unknown) {
      console.warn("[desktop-pairing] desktop link notice failed", error instanceof Error ? error.name : "Error");
    }
  }

  /**
   * This device's pairing key, when the requested computer has it paired at the
   * current revision (spec 2716): what the desktop link signs its admission with.
   * Null when signed out, unpaired, paired to another device, or disconnecting.
   */
  async function linkIdentity(signal: AbortSignal, slot?: string): Promise<PairedLinkIdentity | null> {
    if (!options.desktopLinkAvailable || (slot && slot === disconnectingSlot)) return null;
    const transport = await createLinkPairingTransport(options.auth, fetchFn, signal, slot);
    if (!transport || transport.runtimeSlot === disconnectingSlot) return null;
    const state = await transport.read(signal);
    if (!state.deviceId) return null;
    const key = await keys.load({ origin: transport.origin, ownerId: transport.ownerId });
    transport.assertCurrent();
    if (!key || key.deviceId !== state.deviceId || transport.runtimeSlot === disconnectingSlot) return null;
    return {
      origin: transport.origin, ownerId: transport.ownerId, runtimeSlot: transport.runtimeSlot, machineId: state.machineId,
      deviceId: key.deviceId, revision: state.revision, privateKey: key.privateKey,
    };
  }

  function cancel() {
    active?.abort();
    actions.revokeAll();
  }

  return {
    async open() {
      if (active) return;
      const operation = new AbortController();
      active = operation;
      try {
        await run(operation.signal);
      } catch (error: unknown) {
        if (operation.signal.aborted) return;
        console.warn("[desktop-pairing] request failed", error instanceof Error ? error.name : "Error");
        try {
          await show(`${noun[0]!.toUpperCase()}${noun.slice(1)} pairing could not be confirmed.`, operation.signal,
            `Open ${platform === "darwin" ? "Mac Pairing" : `Pair This ${noun}`} again to check the current state.`);
        } catch (dialogError: unknown) {
          if (!operation.signal.aborted) {
            console.warn("[desktop-pairing] could not open dialog", dialogError instanceof Error ? dialogError.name : "Error");
          }
        }
      } finally {
        active = undefined;
      }
    },
    acquireActionPairing,
    acquireFullAccessPairing,
    linkIdentity,
    /** Whether the owner allowed desktop link Full Access at the pairing the link proves. */
    linkFullAccess: async (identity: PairedLinkIdentity) => options.desktopLinkAvailable && hasLinkFullAccess(
      { origin: identity.origin, ownerId: identity.ownerId, runtimeSlot: identity.runtimeSlot },
      { machineId: identity.machineId, deviceId: identity.deviceId, revision: identity.revision },
    ),
    cancel,
    dispose() {
      keys.dispose();
      cancel();
    },
  };
}
