/** Public customer VPS service contracts, split from customer-vps.ts. */
import type { PlatformDB, UserMachineProvisioningClass, UserMachineRecord } from './db.js';
import type { CustomerVpsConfig } from './customer-vps-config.js';
import { type RegistrationToken } from './customer-vps-auth.js';
import type { HetznerClient } from './customer-vps-hetzner.js';
import { type CustomerVpsSystemStore } from './customer-vps-r2.js';
import {
  type CustomerVpsStatus,
  type PreviewProvisionInput,
  type ProvisionRequest,
  type RegisterRequest,
  type RecoverRequest,
  type ResizeMachineRequest,
} from './customer-vps-schema.js';
import { type CustomerVpsSpeechActivationTarget } from './customer-vps-speech-activation.js';
import { type SpeechFleetActivationPageResult } from './speech/fleet-activation.js';
import { type BillingEntitlement } from './billing.js';
import { type NewProvisioningJob } from './customer-vps-provisioning-jobs.js';
import type { SubstrateRegistry } from './substrates/registry.js';
import type { PreviewRuntimeAccessActivator } from './preview-runtime-activation.js';

export interface ProvisionResponse {
  machineId: string;
  status: 'provisioning' | 'running';
  etaSeconds: number;
  /** Set when the computer is a VM on Matrix bare metal (a Studio v2 Builder); absent on Hetzner. */
  substrate?: 'metal' | 'hetzner';
  /**
   * `capacity`: paid for, and in line until a metal host has room (spec 2792
   * LC-3). `machineId` is then the owner's place in line, not a VM.
   */
  waiting?: 'capacity';
}

/** Spec 2712: a preview also reports the substrate it runs on. */
export interface PreviewProvisionResponse extends ProvisionResponse {
  substrate: 'metal' | 'hetzner';
}

export interface PrivatePreviewStartInput {
  clerkUserId: string;
  sourcePr: number;
  bundleVersion: string;
}

export interface PrivatePreviewStartResponse extends ProvisionResponse {
  handle: string;
}

export interface PrivatePreviewUpdateInput {
  clerkUserId: string;
  machineId: string;
  bundleVersion: string;
}

export interface PrivatePreviewUpdateResponse {
  machineId: string;
  status: 'updating';
}

export interface ProvisionOptions {
  dispatch?: 'wait' | 'detached';
}

export interface RegisterResponse {
  registered: true;
  status: 'running';
  warnings?: string[];
}

export interface DeleteResponse {
  deleted: true;
  machineId: string;
  status: 'deleted';
}

export interface RecoverResponse {
  oldMachineId: string | null;
  machineId: string;
  runtimeSlot: string;
  status: 'recovering';
  etaSeconds: number;
}

export interface ResizeResponse {
  machineId: string;
  serverType: string;
  status: 'running';
}

export interface StatusResponse {
  machineId: string;
  clerkUserId: string;
  handle: string;
  runtimeSlot: string;
  runtimeTokenEpoch: number;
  provisioningClass: UserMachineProvisioningClass;
  /** Spec 2712: where the runtime runs; metal rows have no public IPv4. */
  substrate: UserMachineRecord['substrate'];
  activationState: 'awaiting_billing' | 'authorized';
  status: CustomerVpsStatus;
  imageVersion: string | null;
  publicIPv4: string | null;
  publicIPv6: string | null;
  provisionedAt: string;
  lastSeenAt: string | null;
  deletedAt: string | null;
  failureCode: string | null;
  failureAt: string | null;
}

export interface DeployResult {
  triggered: number;
  failed: number;
  results: Array<{ machineId: string; handle: string; status: 'triggered' | 'failed'; error?: string }>;
}

export interface DeployTarget {
  version?: string;
  channel?: 'stable' | 'canary' | 'beta' | 'dev';
  handle?: string;
}

export type SpeechActivationTarget = CustomerVpsSpeechActivationTarget;

export interface CustomerVpsService {
  provision(input: ProvisionRequest, options?: ProvisionOptions): Promise<ProvisionResponse>;
  provisionForCheckout(
    input: ProvisionRequest,
    prebillingIntentId: string,
    options?: ProvisionOptions,
  ): Promise<ProvisionResponse>;
  provisionPreview(input: PreviewProvisionInput): Promise<PreviewProvisionResponse>;
  startPrivatePreview(input: PrivatePreviewStartInput, options?: ProvisionOptions): Promise<PrivatePreviewStartResponse>;
  updatePrivatePreview(input: PrivatePreviewUpdateInput): Promise<PrivatePreviewUpdateResponse>;
  register(token: string | undefined, input: RegisterRequest): Promise<RegisterResponse>;
  recover(input: RecoverRequest): Promise<RecoverResponse>;
  resize(input: ResizeMachineRequest & { machineId: string }): Promise<ResizeResponse>;
  suspendForBilling(machineId: string, shouldContinue?: () => Promise<boolean>): Promise<void>;
  resumeForBilling(machineId: string, shouldContinue?: () => Promise<boolean>): Promise<void>;
  status(machineId: string): Promise<StatusResponse>;
  delete(machineId: string): Promise<DeleteResponse>;
  deploy(target?: DeployTarget): Promise<DeployResult>;
  activateSpeech(target?: SpeechActivationTarget): Promise<SpeechFleetActivationPageResult>;
  listAllMachines(): Promise<StatusResponse[]>;
  dispatchProvisioningJobs(): Promise<{ checked: number; completed: number; failed: number }>;
  setPrebillingFallbackReconciler?(reconcile: (() => Promise<unknown>) | undefined): void;
  /** Spec 2712: binds the metal runtime's provisioner for `substrate: "metal"` previews. */
  setMetalPreviewProvisioner?(provisioner: MetalPreviewProvisioner | undefined): void;
  /** Spec 2792 LC-3: binds the metal runtime's Builder provisioner for plans whose server type is `metal`. */
  setPaidMetalBuilder?(builder: PaidMetalBuilder | undefined): void;
  reconcileProvisioning(): Promise<{ checked: number; failed: number; running: number }>;
}

export interface CustomerVpsServiceDeps {
  db: PlatformDB;
  config: CustomerVpsConfig;
  hetzner: HetznerClient;
  substrates?: Pick<SubstrateRegistry, 'get' | 'resolveUpstream'>;
  systemStore: CustomerVpsSystemStore;
  cloudInitTemplate?: string;
  machineIdFactory?: () => string;
  tokenFactory?: (now: Date, ttlMs: number) => RegistrationToken;
  postgresPasswordFactory?: () => string;
  now?: () => Date;
  provisioningJobIdFactory?: () => string;
  enqueueProvisioningJob?: (db: PlatformDB, job: NewProvisioningJob) => Promise<void>;
  scheduleProvisioningDispatch?: (dispatch: () => Promise<void>) => void;
  fetchDispatcher?: import('undici').Dispatcher;
  resolveBillingEntitlement?: (
    db: PlatformDB,
    clerkUserId: string,
    runtimeSlot: string,
  ) => Promise<BillingEntitlement | null | undefined>;
  /** Activates exact-machine bounded AI and speech for owner-only Private Previews after registration. */
  activatePreviewRuntimeAccess?: PreviewRuntimeAccessActivator;
  /** Called after a registration commits (ENG-520 free runtime telemetry). Fire-and-forget; must not throw. */
  onRegistered?: (machine: UserMachineRecord, at: Date) => void;
  /** Places `substrate: "metal"` previews (spec 2712); absent answers metal_unavailable. */
  metalPreviews?: MetalPreviewProvisioner;
  /** Builds plans whose server type is `metal` (spec 2792 LC-3); absent answers provider_unavailable, never Hetzner. */
  paidBuilder?: PaidMetalBuilder;
}

export type PaidMetalBuilder = Pick<import('./substrates/metal-paid-builder.js').PaidBuilder, 'provision'>;

export type MetalPreviewProvisioner = Pick<import('./substrates/metal-provisioner.js').MetalProvisioner, 'provisionPreview'>;
