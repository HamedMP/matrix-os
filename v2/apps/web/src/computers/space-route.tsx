import { isLiveSpaceId } from "@mos/client";
import { useParams } from "@tanstack/react-router";

import { SpaceOverview } from "../library/space-overview";
import { LiveSpacePlace } from "./live-space";

export const SpaceRoute = () => {
  const { spaceId } = useParams({ from: "/spaces/$spaceId" });
  return isLiveSpaceId(spaceId) ? <LiveSpacePlace spaceId={spaceId} /> : <SpaceOverview />;
};
