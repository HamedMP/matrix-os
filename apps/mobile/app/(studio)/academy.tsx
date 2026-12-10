import { useQuery, useQueryClient } from "@tanstack/react-query";
import { homeComputer } from "@matrix-os/contracts/mobile";

import { AcademyHomeScreen } from "@/components/fleet/AcademyHomeScreen";
import { FeatureUnsupportedError, useMobileClient } from "@/lib/client";
import { useStudioComputers } from "@/lib/studio/use-studio-computers";

/** More › Academy (M18.1), read from the home computer. */
export default function AcademyRoute() {
  const client = useMobileClient();
  const queryClient = useQueryClient();
  const home = homeComputer(useStudioComputers().computers);
  const academy = useQuery({
    queryKey: ["academy-home", home?.id ?? ""],
    queryFn: () => client.computer(home!.id).academy.home(),
    enabled: home !== null,
    retry: (failures, error) => !(error instanceof FeatureUnsupportedError) && failures < 1,
  });
  return (
    <AcademyHomeScreen
      home={academy.data}
      error={academy.error}
      computerLabel={home?.label ?? "this computer"}
      onStart={async (lessonId, project) => {
        if (!home) throw new Error("No home computer");
        await client.computer(home.id).academy.startLesson(lessonId, project);
      }}
      onDismiss={async (id) => {
        if (!home) throw new Error("No home computer");
        await client.computer(home.id).academy.dismissPick(id);
        void queryClient.invalidateQueries({ queryKey: ["academy-home", home.id] });
      }}
    />
  );
}
