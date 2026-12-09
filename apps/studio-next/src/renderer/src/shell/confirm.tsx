import { ConfirmDialog } from "@matrix-os/studio-ui";
import { create } from "zustand";

/** In-app confirm (e.g. ⌘W on a running terminal): Studio/Dialog 3032:440. Enter confirms (focused button), Esc cancels. */
interface ConfirmRequest { title: string; body?: string; confirm: string; destructive?: boolean; resolve(ok: boolean): void }
const useConfirmStore = create<{ request: ConfirmRequest | null }>(() => ({ request: null }));

export function askConfirm(input: Omit<ConfirmRequest, "resolve">): Promise<boolean> {
  useConfirmStore.getState().request?.resolve(false);
  return new Promise((resolve) => useConfirmStore.setState({ request: { ...input, resolve } }));
}

export function ConfirmHost() {
  const request = useConfirmStore((state) => state.request);
  const finish = (ok: boolean) => {
    useConfirmStore.setState({ request: null });
    request?.resolve(ok);
  };
  return (
    <ConfirmDialog
      open={Boolean(request)}
      title={request?.title ?? ""}
      description={request?.body}
      confirmLabel={request?.confirm ?? "OK"}
      destructive={request?.destructive ?? true}
      onConfirm={() => finish(true)}
      onCancel={() => finish(false)}
    />
  );
}
