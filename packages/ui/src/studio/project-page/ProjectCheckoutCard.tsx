import { AlertTriangle, FolderOpen, GitBranch, LoaderCircle, Plus, RotateCw, Settings } from "lucide-react";
import type {
  StudioCheckout, StudioCloneDestination, StudioCloneFailureCode, StudioComputerId, StudioProjectId, StudioProjectTargetState,
} from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import { ComputerMark } from "../primitives/ComputerMark.js";
import type { ComputerIdentity } from "../computers/computer-identity.js";
import type { StudioProjectCloneBinding } from "./project-page-host.js";
import { useProjectClone } from "./use-project-clone.js";

const GIT_STATUS = { clean: "Clean", dirty: "Dirty", not_git: "Folder", unavailable: "Git status unavailable" } satisfies Record<StudioCheckout["git"]["status"], string>;
const FAILURE: Record<StudioCloneFailureCode, string> = {
  wrong_target: "The destination computer changed.",
  forbidden: "You don’t have access to clone on this computer.",
  offline: "The computer went offline.",
  computer_ssh_auth_required: "The computer rejected its SSH credentials.",
  repository_auth_required: "Repository authentication failed on this computer.",
  unsupported_recipe: "This Project has no supported clone source.",
  invalid_destination: "The destination folder is unavailable.",
  folder_conflict: "A folder already exists at the destination.",
  request_conflict: "The clone request no longer matches this destination.",
  clone_failed: "The repository could not be cloned.",
  cancelled: "The clone was cancelled.",
};
const DEFAULT_MARKS: Record<"local" | "ssh" | "hosted", ComputerIdentity> = {
  local: { icon: "laptop", color: "cyan", emoji: "" },
  ssh: { icon: "server", color: "brown", emoji: "" },
  hosted: { icon: "cloud", color: "lime", emoji: "" },
};

function CheckoutFacts({ checkout, open }: { checkout: StudioCheckout; open?: () => void }) {
  const { branch, ahead, behind, status } = checkout.git;
  const branchLabel = branch ?? (status === "clean" || status === "dirty" ? "Detached HEAD" : null);
  return (
    <div className="st-project-checkout">
      <code className="st-project-checkout-path">{checkout.path}</code>
      <div className="st-project-checkout-git">
        {branchLabel !== null ? (
          <span className="st-project-branch"><GitBranch aria-hidden />{branchLabel}</span>
        ) : null}
        {ahead !== null && behind !== null ? (
          <span className="st-project-divergence" aria-label={`${ahead} ahead, ${behind} behind`}>
            ↑{ahead} ↓{behind}
          </span>
        ) : null}
        <span className="st-project-git-status" data-status={status}>{GIT_STATUS[status]}</span>
      </div>
      {open ? (
        <Button size="sm" tone="studio" variant="ghost" onClick={open}><FolderOpen aria-hidden />Open folder</Button>
      ) : null}
    </div>
  );
}

function destinationPath(destination: Pick<StudioCloneDestination, "parentFolder" | "name">) {
  return destination.parentFolder ? `${destination.parentFolder}/${destination.name}` : destination.name;
}

function CloneLocation({ destination }: { destination: Omit<StudioCloneDestination, "recipeLabel"> & { recipeLabel?: string } }) {
  return <dl className="st-project-clone-location">
    {destination.recipeLabel ? <div><dt>From</dt><dd>{destination.recipeLabel}</dd></div> : null}
    <div><dt>Into</dt><dd><code>{destinationPath(destination)}</code></dd></div>
  </dl>;
}

function targetStatus(state: StudioProjectTargetState, name: string) {
  if (state.status === "ready") return state.checkouts.length === 0 ? "No checkout yet" : "Checking checkout details…";
  if (state.status === "loading") return "Checking this computer…";
  if (state.status === "offline") return "Offline";
  if (state.status === "forbidden") return "Access unavailable";
  if (state.status === "auth_required") {
    if (state.kind === "computer_ssh") return `Can't reach ${name}`;
    return state.kind === "repository" ? "Repository authentication required" : "Sign-in required";
  }
  return "Computer unavailable";
}

function CloneFeedback({ state, active, canRetry, retry, recheck, reload }: {
  state: ReturnType<typeof useProjectClone>["state"];
  active: boolean;
  canRetry: boolean;
  retry(): void;
  recheck(): void;
  reload(): void;
}) {
  if (state.status === "pending") return <>
    {state.progressPercent !== undefined ? (
      <progress aria-label="Clone progress" max={100} value={state.progressPercent}>{state.progressPercent}%</progress>
    ) : null}
    <p className="st-project-checkout-note">The checkout appears after this computer confirms the clone.</p>
  </>;
  if (state.status === "recheck") return active
    ? <div className="st-project-checkout-actions"><Button size="sm" tone="studio" variant="outline" onClick={recheck}>Check clone status</Button></div> : null;
  if (state.status === "retired") return <>
    <p className="st-project-checkout-note">The destination computer changed during the clone.</p>
    {active ? <div className="st-project-checkout-actions"><Button size="sm" tone="studio" variant="outline" onClick={reload}>Refresh checkouts</Button></div> : null}
  </>;
  if (state.status === "idle") return null;
  return <>
    {state.status === "failed" ? <p className="st-project-checkout-note">{FAILURE[state.code]} No checkout was added.</p> : null}
    {canRetry ? <div className="st-project-checkout-actions">
      <Button size="sm" tone="studio" variant="primary" onClick={retry}><RotateCw aria-hidden />Retry</Button>
    </div> : null}
  </>;
}

export function ProjectCheckoutCard({ projectId, computerId, name, identity, isHome, active, target, checkouts, binding, catalogSignal,
  onConfirmed, onOpen, onFixComputer, onReload }: {
  projectId: StudioProjectId;
  computerId: StudioComputerId;
  name: string;
  identity?: ComputerIdentity;
  isHome: boolean;
  active: boolean;
  target: StudioProjectTargetState;
  checkouts: readonly StudioCheckout[];
  binding: StudioProjectCloneBinding | null;
  catalogSignal: AbortSignal;
  onConfirmed(checkout: StudioCheckout): void;
  onOpen?(checkout: StudioCheckout): void;
  onFixComputer?(): void;
  onReload(): void;
}) {
  const clone = useProjectClone({ active, binding, catalogSignal, onConfirmed });
  const { state } = clone;
  const destination = target.status === "ready" ? target.cloneDestination : undefined;
  const canClone = active && !!destination && !!binding && !binding.signal.aborted && !catalogSignal.aborted
    && target.status === "ready" && target.checkouts.length === 0 && checkouts.length === 0;
  const start = () => {
    if (canClone) clone.start({ projectId, computerId, parentFolder: destination.parentFolder, name: destination.name });
  };
  const mark = identity ?? DEFAULT_MARKS[computerId === "local" ? "local" : computerId.startsWith("ssh:") ? "ssh" : "hosted"];
  const pending = state.status === "pending";
  const failed = state.status === "failed";
  const replay = state.status === "retry";
  const reviewDestination = replay ? state.destination : state.status === "idle" || failed ? destination : undefined;
  const recheck = state.status === "recheck";
  const retired = state.status === "retired" && checkouts.length === 0;
  const needsSshAuth = target.status === "auth_required" && target.kind === "computer_ssh";
  const status = pending ? "Cloning…" : failed ? "Clone failed" : recheck || retired ? "Clone status unavailable"
    : target.status !== "ready" || checkouts.length === 0 ? targetStatus(target, name) : null;

  return (
    <section className="st-project-checkout-card" aria-label={name}
      data-state={failed || needsSshAuth ? "failed" : pending ? "pending" : checkouts.length > 0 ? "checkout" : target.status}>
      <ComputerMark identity={mark} size="lg" />
      <div className="st-project-checkout-body">
        <header className="st-project-card-head">
          <div className="st-project-card-heading">
            <h3>{name}</h3>
            {isHome ? <span className="st-project-home-badge">Home</span> : null}
          </div>
          {pending ? <LoaderCircle aria-hidden className="st-project-clone-spinner" /> : null}
          {failed || needsSshAuth ? <AlertTriangle className="st-project-clone-error" aria-hidden /> : null}
          {canClone && state.status === "idle" ? (
            <Button size="sm" tone="studio" variant="primary" onClick={start}><Plus aria-hidden />Clone here</Button>
          ) : null}
        </header>
        {status ? <p className="st-project-target-status" role={failed || recheck || retired ? "alert" : "status"}>{status}</p> : null}
        {checkouts.map((checkout) => <CheckoutFacts key={checkout.checkoutId} checkout={checkout}
          open={onOpen && active && target.status === "ready" && target.checkouts.some(({ checkoutId }) => checkoutId === checkout.checkoutId)
            ? () => onOpen(checkout) : undefined} />)}
        {target.status === "offline" && checkouts.length === 0 ? <p className="st-project-checkout-note">Checkout unknown until it reconnects.</p> : null}
        {canClone && reviewDestination ? <CloneLocation destination={reviewDestination} /> : null}
        <CloneFeedback state={checkouts.length ? { status: "idle" } : state} active={active} canRetry={canClone}
          retry={replay ? clone.replay : start} recheck={clone.recheck} reload={onReload} />
        {needsSshAuth ? <>
          <p className="st-project-checkout-note">Connect to this computer with an approved SSH key to use it here.</p>
          <div className="st-project-checkout-actions">
            {onFixComputer ? <Button size="sm" tone="studio" variant="outline" onClick={onFixComputer}><Settings aria-hidden />Fix in Settings</Button> : null}
            <Button size="sm" tone="studio" variant="outline" onClick={onReload}><RotateCw aria-hidden />Retry</Button>
          </div>
        </> : null}
      </div>
    </section>
  );
}
