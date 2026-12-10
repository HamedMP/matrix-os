import type {
  BrowserAgentAccess, BrowserAgentAccessListResponse, BrowserAgentAccessSetRequest, BrowserAgentModeSetRequest, BrowserDecideRequest,
  BrowserPreapprovalListResponse, BrowserPreapprovalRevokeRequest, BrowserRun, BrowserRunControlRequest, BrowserRunsListRequest,
  BrowserRunsListResponse, BrowserRunStepsResponse, BrowserStreamOpenResponse,
  BrowserPreferences, BrowserPreferencesSetRequest, BrowserSettingsResponse,
} from "@matrix-os/contracts/browser-runs";
import type { CallOptions } from "../transport.js";

/**
 * `client.computer(slot).browser.runs.*` and `browser.agentAccess.*` (spec 2787 browser-use.md). Renderers
 * code against this interface; the skeleton ships an in-memory fixture (`@matrix-os/ui/browser-runs`)
 * and the backend layer adds the transport-backed implementation. Every method throws `MatrixClientError`.
 */
export interface BrowserRunsClient {
  list(input: BrowserRunsListRequest, options?: CallOptions): Promise<BrowserRunsListResponse>;
  get(input: { runId: string }, options?: CallOptions): Promise<BrowserRun>;
  steps(input: { runId: string; cursor?: string }, options?: CallOptions): Promise<BrowserRunStepsResponse>;
  stop(input: BrowserRunControlRequest, options?: CallOptions): Promise<BrowserRun>;
  /** Owner session only, never reachable by token. */
  takeControl(input: BrowserRunControlRequest, options?: CallOptions): Promise<BrowserRun>;
  handBack(input: BrowserRunControlRequest, options?: CallOptions): Promise<BrowserRun>;
  decide(input: BrowserDecideRequest, options?: CallOptions): Promise<BrowserRun>;
  /** The live view's 60 s single-use ticket (owner session only). Optional: fixtures have no live view. */
  openStream?(input: { runId: string }, options?: CallOptions): Promise<BrowserStreamOpenResponse>;
  /** Settings › Browser: profiles and the owner's preferences. Optional: fixtures have none. */
  settings?: {
    get(options?: CallOptions): Promise<BrowserSettingsResponse>;
    set(input: BrowserPreferencesSetRequest, options?: CallOptions): Promise<BrowserPreferences>;
  };
  agentAccess: {
    get(input: { computerId: string }, options?: CallOptions): Promise<BrowserAgentAccess>;
    set(input: BrowserAgentAccessSetRequest, options?: CallOptions): Promise<BrowserAgentAccess>;
    /** Every computer plus the shared approval mode (Settings › Browser, 84.16). */
    list(options?: CallOptions): Promise<BrowserAgentAccessListResponse>;
    setMode(input: BrowserAgentModeSetRequest, options?: CallOptions): Promise<BrowserAgentAccessListResponse>;
  };
  preapprovals: {
    list(options?: CallOptions): Promise<BrowserPreapprovalListResponse>;
    /** Owner session only. */
    revoke(input: BrowserPreapprovalRevokeRequest, options?: CallOptions): Promise<BrowserPreapprovalListResponse>;
  };
}
