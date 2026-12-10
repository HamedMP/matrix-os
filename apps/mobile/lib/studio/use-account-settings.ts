import { useState } from "react";
import { useAuth } from "@clerk/clerk-expo";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { describeAccountDeletionFailure } from "@/lib/account-deletion";
import { useMobileClient } from "@/lib/client";
import type { AccountDeletionStatus, AccountExportPage } from "@/lib/settings-client";
import { settingsQueryKeys, useSettingsOwner } from "@/lib/studio/settings-queries";

/**
 * Deletion state through the mobile client. As in today's screen, the state
 * on screen changes only when the server answers a request with the new state.
 */
export function useStudioAccountDeletion() {
  const client = useMobileClient();
  const { isLoaded, isSignedIn, userId } = useAuth();
  const owner = useSettingsOwner();
  const queryClient = useQueryClient();
  const deletion = client.account?.deletion;
  const enabled = Boolean(deletion && isLoaded && isSignedIn && userId);
  const queryKey = settingsQueryKeys.accountDeletion(owner);
  const [actionError, setActionError] = useState<string | null>(null);
  // Set from the mutation's own callbacks, which run in its promise chain, so
  // the button is released in the same turn the server's answer lands.
  const [pending, setPending] = useState<"schedule" | "cancel" | null>(null);

  const status = useQuery({
    queryKey,
    enabled,
    staleTime: 0,
    queryFn: () => {
      if (!deletion) throw new Error("Account deletion unavailable.");
      return deletion.status();
    },
  });
  const confirmed = (action: "schedule" | "cancel") => ({
    // A status read already in flight was sent before this request and must not replace its answer.
    onMutate: async () => {
      setActionError(null);
      setPending(action);
      await queryClient.cancelQueries({ queryKey });
    },
    onSuccess: (next: AccountDeletionStatus) => {
      queryClient.setQueryData(queryKey, next);
    },
    onError: (error: Error) => {
      console.warn("[mobile] account request failed", error.name);
      setActionError(describeAccountDeletionFailure(error, action));
    },
    onSettled: () => {
      setPending(null);
      void queryClient.invalidateQueries({ queryKey });
    },
  });
  const request = useMutation({
    mutationFn: () => {
      if (!deletion) throw new Error("Account deletion unavailable.");
      return deletion.request();
    },
    ...confirmed("schedule"),
  });
  const cancel = useMutation({
    mutationFn: () => {
      if (!deletion) throw new Error("Account deletion unavailable.");
      return deletion.cancel();
    },
    ...confirmed("cancel"),
  });

  return {
    enabled,
    status: status.data,
    isError: status.isError,
    reload: () => void status.refetch(),
    actionError,
    request: () => request.mutate(),
    isRequesting: pending === "schedule",
    cancel: () => cancel.mutate(),
    isCancelling: pending === "cancel",
  };
}

/** Backed-up file links, fetched on demand; a failed refresh keeps the list already shown. */
export function useStudioAccountExport() {
  const client = useMobileClient();
  const [page, setPage] = useState<AccountExportPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setLoading] = useState(false);
  const files = useMutation({
    mutationFn: (cursor: string | undefined) => {
      const exporter = client.account?.export;
      if (!exporter) throw new Error("Export unavailable.");
      return exporter.files(cursor);
    },
    onMutate: () => {
      setError(null);
      setLoading(true);
    },
    onSettled: () => setLoading(false),
    onSuccess: (next, cursor) => {
      setPage((current) => (cursor && current ? { ...next, files: [...current.files, ...next.files] } : next));
    },
    onError: (failure: Error) => {
      console.warn("[mobile] export list failed", failure.name);
      setError(describeAccountDeletionFailure(failure, "export"));
    },
  });
  return {
    files: page?.files ?? null,
    instructions: page?.instructions ?? [],
    hasMore: Boolean(page?.nextCursor),
    error,
    load: () => files.mutate(undefined),
    loadMore: () => files.mutate(page?.nextCursor ?? undefined),
    isLoading,
  };
}
