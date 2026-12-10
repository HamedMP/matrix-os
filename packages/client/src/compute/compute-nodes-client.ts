import type {
  ComputeNode, ComputeNodeUpdateRequest, EnrollmentDecision, InstallCommand, InstallCommandRequest, PendingEnrollment, Readiness,
  StudioEnrollmentLookupRequest, StudioEnrollmentDecisionRequest,
} from "@matrix-os/contracts/compute-nodes";
import type { CallOptions } from "../transport.js";

/**
 * `client.computeNodes.*` (spec 2798 §6), served by the owner's gateway under `/api/compute-nodes/*`.
 * The node itself talks to the enrollment and heartbeat routes (matrix-node wire contract); these are
 * the owner's side: the install command, approval, readiness and the list.
 */
export interface ComputeNodesClient {
  installCommand(input: InstallCommandRequest, options?: CallOptions): Promise<InstallCommand>;
  enrollments: {
    lookup(input: StudioEnrollmentLookupRequest, options?: CallOptions): Promise<PendingEnrollment>;
    decide(input: StudioEnrollmentDecisionRequest, options?: CallOptions): Promise<EnrollmentDecision>;
  };
  readiness(input: { nodeId: string }, options?: CallOptions): Promise<Readiness>;
  list(options?: CallOptions): Promise<ComputeNode[]>;
  update(input: ComputeNodeUpdateRequest, options?: CallOptions): Promise<ComputeNode>;
  remove(input: { nodeId: string; confirmName: string; baseRevision: number }, options?: CallOptions): Promise<void>;
}
