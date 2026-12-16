"use client";

/**
 * What the blackboard asks of the OS view that hosts it (spec 2797 → Rollout
 * and surfaces). The board, its host layer and its compose client are one
 * implementation for Web Desktop, Web Canvas and Electron Desktop; only these
 * services differ. Web supplies its query-token socket, Settings dialog, view
 * store, Chat client and `AppViewer`; Electron Desktop supplies its
 * header-authenticated socket, Settings dialog, view store and Chat client. Modules under `shell/src/blackboard`
 * that Electron Desktop draws import nothing shell-only (`@/…`): what they
 * need from a surface comes through this context.
 */
import { createContext, useContext, type ReactNode } from "react";
import type { CanonicalChatApprovalDecision, CanonicalChatDetailResponse, OsViewMode } from "@matrix-os/contracts";

export interface BlackboardViewSwitch {
  mode: OsViewMode;
  /** The views this surface offers now; the blackboard only while its gate is open. */
  modes: readonly OsViewMode[];
  setMode(mode: OsViewMode): void;
}

/** The Chat calls a chat view makes: its pending approvals and the owner's answers to them. */
export interface BlackboardChatClient {
  detail(chatId: string): Promise<Pick<CanonicalChatDetailResponse, "runs" | "turns" | "messages" | "activities">>;
  submitApproval(chatId: string, runId: string, approvalId: string, decision: CanonicalChatApprovalDecision, clientRequestId: string, actionDigest?: string): Promise<unknown>;
}

export interface BlackboardHostServices {
  /** The `/ws/blackboard` URL, with whatever auth this surface's upgrades carry. */
  socketUrl(): Promise<string>;
  views: BlackboardViewSwitch;
  /** Opens this surface's Settings at the AI providers section. */
  openSettings(): void;
  /** Draws an app for `app.window` and `app.live`, the way this surface runs apps. */
  renderApp(slug: string): ReactNode;
  /** This surface's Chat client on the board's gateway. */
  chatClient(gatewayUrl: string): BlackboardChatClient;
  /** Stacking of the views frame and the host layer within this surface. */
  layers: { views: number; host: number };
}

const BlackboardHostContext = createContext<BlackboardHostServices | null>(null);

export function BlackboardHostProvider({ services, children }: { services: BlackboardHostServices; children: ReactNode }) {
  return <BlackboardHostContext.Provider value={services}>{children}</BlackboardHostContext.Provider>;
}

export function useBlackboardHost(): BlackboardHostServices {
  const services = useContext(BlackboardHostContext);
  if (!services) throw new Error("The blackboard needs a BlackboardHostProvider");
  return services;
}
