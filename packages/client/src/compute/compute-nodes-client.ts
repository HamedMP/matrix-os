import type {
  ComputeNode, EnrollmentStatus, InstallCommand, InstallCommandRequest, PendingEnrollment, Readiness,
} from "@matrix-os/contracts/compute-nodes";
import type { CallOptions } from "../transport.js";

/**
 * `client.computeNodes.*` (platform; spec 2798 §6). The skeleton ships an in-memory fixture
 * (`@matrix-os/ui/compute-onboarding`); the backend layer binds these to `/api/auth/compute-*`.
 */
export interface ComputeNodesClient {
  installCommand(input: InstallCommandRequest, options?: CallOptions): Promise<InstallCommand>;
  enrollments: {
    lookup(input: { userCode: string }, options?: CallOptions): Promise<PendingEnrollment>;
    decide(input: { userCode: string; decision: "approve" | "deny" }, options?: CallOptions): Promise<{ status: EnrollmentStatus; nodeId: string | null }>;
  };
  readiness(input: { nodeId: string }, options?: CallOptions): Promise<Readiness>;
  list(options?: CallOptions): Promise<ComputeNode[]>;
  update(input: { nodeId: string; displayName?: string; keepAwakeOnAc?: boolean; baseRevision: number }, options?: CallOptions): Promise<ComputeNode>;
  remove(input: { nodeId: string; confirmName: string; baseRevision: number }, options?: CallOptions): Promise<void>;
}
