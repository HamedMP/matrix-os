import { useMemo } from "react";
import { useAuth } from "@clerk/clerk-expo";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";

import {
  createFile,
  createFolder,
  fetchActiveComputer,
  fetchFileList,
  fileReadFailure,
  mobileQueryKeys,
  type FileListResponse,
  type FileReadFailure,
} from "@/lib/requests";
import { HOSTED_GATEWAY_URL } from "@/lib/storage";
import { showToast } from "@/lib/toast";
import { appendCreatedFileEntry } from "./file-directory-cache";

/** Why there is no list to show. One that was read stays when reading it again fails, unless its folder is gone. */
function listFailure(list: Pick<UseQueryResult, "data" | "error" | "isError">): FileReadFailure | null {
  if (!list.isError) return null;
  const failure = fileReadFailure(list.error);
  return failure === "missing" || !list.data ? failure : null;
}

export function useComputerDirectory(path: string) {
  const queryClient = useQueryClient();
  const { getToken, isLoaded, isSignedIn, userId } = useAuth();
  const authEnabled = Boolean(isLoaded && isSignedIn && userId);
  const activeComputer = useQuery({
    queryKey: mobileQueryKeys.activeComputer(userId ?? "signed-out"),
    enabled: authEnabled,
    queryFn: async () => {
      const token = await getToken();
      if (!token) throw new Error("Computer unavailable.");
      return fetchActiveComputer(token);
    },
  });
  const computer = activeComputer.data;
  const computerKey = computer ? `${computer.handle}:${computer.runtimeSlot}` : "none";
  const directory = useQuery({
    queryKey: mobileQueryKeys.files(userId ?? "signed-out", computerKey, path),
    enabled: authEnabled && Boolean(computer),
    queryFn: async () => {
      if (!computer) throw new Error("Files unavailable.");
      return fetchFileList(getToken, `${HOSTED_GATEWAY_URL}${computer.gatewayPath}`, path);
    },
  });
  const directoryQueryKey = mobileQueryKeys.files(
    userId ?? "signed-out",
    computerKey,
    path,
  );
  const createEntryMutation = useMutation({
    mutationFn: async ({ name, type }: { name: string; type: "directory" | "file" }) => {
      if (!authEnabled || !computer) throw new Error("Could not create item. Try again.");
      const gatewayUrl = `${HOSTED_GATEWAY_URL}${computer.gatewayPath}`;
      if (type === "directory") {
        await createFolder(getToken, gatewayUrl, path, name);
      } else {
        await createFile(getToken, gatewayUrl, path, name);
      }
    },
    onSuccess: (_result, { name, type }) => {
      queryClient.setQueryData<FileListResponse>(directoryQueryKey, (current) => (
        current ? appendCreatedFileEntry(current, name, type) : current
      ));
      void queryClient.invalidateQueries({ queryKey: directoryQueryKey });
    },
  });
  const entries = useMemo(
    () => [...(directory.data?.entries ?? [])].sort((left, right) => {
      if (left.type !== right.type) return left.type === "directory" ? -1 : 1;
      return left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
    }),
    [directory.data?.entries],
  );

  const failure = activeComputer.isError && !computer ? "no-answer" : listFailure(directory);

  return {
    computer,
    entries,
    isPending: authEnabled && (
      activeComputer.isPending
      || (Boolean(computer) && directory.isPending)
    ),
    isError: failure !== null,
    failure,
    createFolder: (name: string) => createEntryMutation.mutateAsync({ name, type: "directory" }),
    createFile: (name: string) => createEntryMutation.mutateAsync({ name, type: "file" }),
    isCreating: createEntryMutation.isPending,
    refresh: async () => {
      const [, list] = await Promise.all([
        activeComputer.refetch(),
        computer ? directory.refetch() : null,
      ]);
      if (list?.isError && listFailure(list) === null) {
        showToast("Could not refresh this folder.", "error");
      }
    },
  };
}
