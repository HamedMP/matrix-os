import { create } from "zustand";
import { Button } from "@/ui/controls";

/** In-app confirm (e.g. ⌘W on a running terminal). Enter confirms (focused button), Esc cancels. */
interface ConfirmRequest { title: string; body?: string; confirm: string; resolve(ok: boolean): void }
const useConfirmStore = create<{ request: ConfirmRequest | null }>(() => ({ request: null }));

export function askConfirm(input: Omit<ConfirmRequest, "resolve">): Promise<boolean> {
  useConfirmStore.getState().request?.resolve(false);
  return new Promise((resolve) => useConfirmStore.setState({ request: { ...input, resolve } }));
}

export function ConfirmHost() {
  const request = useConfirmStore((state) => state.request);
  if (!request) return null;
  const finish = (ok: boolean) => {
    useConfirmStore.setState({ request: null });
    request.resolve(ok);
  };
  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center bg-black/10 pt-[18vh]" onPointerDown={(event) => { if (event.target === event.currentTarget) finish(false); }}>
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); finish(false); } }}
        className="w-[360px] rounded-lg border border-border-default bg-surface-raised p-4 shadow-[0_1px_1.5px_rgba(0,0,0,0.06),0_8px_12px_rgba(0,0,0,0.12)]"
      >
        <div id="confirm-title" className="type-body-strong text-text-primary">{request.title}</div>
        {request.body ? <div className="type-small mt-1 text-text-muted">{request.body}</div> : null}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => finish(false)}>Cancel</Button>
          <Button variant="primary" onClick={() => finish(true)} autoFocus>{request.confirm}</Button>
        </div>
      </div>
    </div>
  );
}
