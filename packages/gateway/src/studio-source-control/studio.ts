import type { StudioV2ModuleContext, StudioV2ModuleHandle } from "../server/studio-v2-startup.js";
import { studioV2FlagOn } from "../studio-ports/studio.js";
import { voiceOwnerFence } from "../voice/live/studio.js";
import { createStudioSourceControl } from "./git-repo.js";
import { createStudioPrFacts } from "./pr-facts.js";
import { createProjectResolver, createPullRequestLister, createStudioSourceControlRoutes } from "./routes.js";

/** Figma 3h.1 / 83.7 Source control: the owner's project repos, `/api/studio/source-control/*`. Owner only. */
export async function startStudioSourceControlStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const isOwner = voiceOwnerFence(ctx);
  ctx.app.route("/", createStudioSourceControlRoutes({
    principal: (c) => ctx.optionalPrincipal(c),
    isOwner,
    flagOn: studioV2FlagOn(ctx),
    resolveProject: createProjectResolver({ homePath: ctx.homePath }),
    sourceControl: createStudioSourceControl({ homePath: ctx.homePath }),
    listPullRequests: createPullRequestLister({ homePath: ctx.homePath }),
    prFacts: createStudioPrFacts({ homePath: ctx.homePath }),
    ...(ctx.commitMessageDrafter ? { commitMessageDrafter: ctx.commitMessageDrafter } : {}),
  }));
  return {};
}
