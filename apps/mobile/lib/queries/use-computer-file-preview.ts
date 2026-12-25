import { useQuery, useQueryClient } from "@tanstack/react-query";

import { locateFile, type ComputerFile } from "@/lib/computer-files";
import { keepPreviousWithin } from "@/lib/queries/keep-previous";
import { useActiveGateway } from "@/lib/queries/use-active-gateway";
import { useProjects } from "@/lib/queries/use-projects";
import { fetchFilePreview, fileReadFailure, mobileQueryKeys, type FilePreview } from "@/lib/requests";

const MISSING: FilePreview = { kind: "unavailable", reason: "missing" };

/** Where a file is on the active computer. Its project's folder has to be known first. */
function useFilePlace(file: ComputerFile) {
  const inProject = file.projectId !== undefined;
  const projects = useProjects({ enabled: inProject, fresh: true });
  const place = locateFile(file, projects.projects);
  const looking = inProject && !place;
  // An agent may have made the project since the list was read.
  const isPending = looking && (projects.isPending || projects.isFetching);
  return { place, isPending, isError: looking && !isPending && projects.isError, refetch: projects.refetch };
}

/** What to show of a file, and where it is on the computer. Its content is kept only while it is on screen. */
export function useComputerFilePreview(file: ComputerFile) {
  const queryClient = useQueryClient();
  const { authEnabled, userId, computerKey, ready, session, isComputerError } = useActiveGateway();
  const { place, ...finding } = useFilePlace(file);
  const query = useQuery({
    queryKey: mobileQueryKeys.filePreview(userId, computerKey, place),
    enabled: ready && Boolean(place?.path),
    gcTime: 0,
    // A file renamed while it is open stays on screen.
    placeholderData: keepPreviousWithin(mobileQueryKeys.filePreviews(userId, computerKey)),
    queryFn: async () => {
      const gateway = await session();
      if (!gateway || !place) throw new Error("File preview unavailable.");
      return fetchFilePreview(gateway.getToken ?? gateway.token, gateway.gatewayUrl, place);
    },
  });

  const noAnswer = isComputerError || finding.isError;
  const readFailure = query.isError ? fileReadFailure(query.error) : null;
  const failure = noAnswer ? "no-answer" : readFailure;
  const nowhere = !finding.isPending && !place?.path;
  const preview = query.data ?? (nowhere && !failure ? MISSING : undefined);

  return {
    place,
    preview,
    isPending: authEnabled && !failure && !preview,
    /** Set only while there is nothing to show. */
    failure: preview ? null : failure,
    /** Reads it again, with whatever failed on the way to it. Rejects when that fails again. */
    refresh: async () => {
      if (isComputerError) {
        await queryClient.refetchQueries({ queryKey: mobileQueryKeys.activeComputer(userId) }, { throwOnError: true });
      } else if (place) await query.refetch({ throwOnError: true });
      else await finding.refetch();
    },
  };
}
