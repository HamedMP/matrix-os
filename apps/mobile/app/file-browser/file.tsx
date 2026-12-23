import { Stack, useLocalSearchParams } from "expo-router";

import { ComputerFilePreview } from "@/components/files/ComputerFilePreview";
import { fileName } from "@/lib/computer-files";

type FileParams = Partial<Record<"name" | "path" | "projectId" | "worktreeId", string | string[]>>;

export default function FileDetailScreen() {
  const params = useLocalSearchParams<FileParams>();
  const [name, path, projectId, worktreeId] = [params.name, params.path, params.projectId, params.worktreeId]
    .map((value) => [value].flat()[0]);
  const title = name || fileName(path ?? "") || "File";

  return (
    <>
      <Stack.Screen options={{ title }} />
      <ComputerFilePreview name={title} file={{ path: path ?? "", projectId, worktreeId }} />
    </>
  );
}
