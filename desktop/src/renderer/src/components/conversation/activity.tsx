import { ConversationSubagentActivity } from "@matrix-os/ui";
import { WorkStepRow, formatStepDuration, workStepVerb, type WorkStep, type WorkStepIcon } from "@matrix-os/ui/studio";
import { CopyAction } from "./message";
import { Marker, MarkerContent } from "./marker";
import type {
  ConversationActivityPresentation,
  ConversationPresentationCallbacks,
} from "./presentation";

/** Figma 3b.3 verbs and glyphs per activity kind; other kinds keep their own label. */
const KIND_STEP: Partial<Record<ConversationActivityPresentation["kind"], { verb: string; icon: WorkStepIcon }>> = {
  command: { verb: "Ran", icon: "command" },
  read: { verb: "Read", icon: "read" },
  search: { verb: "Searched", icon: "search" },
  web_search: { verb: "Searched", icon: "search" },
  edit: { verb: "Edited", icon: "edit" },
  file_change: { verb: "Edited", icon: "edit" },
};

function activityStep(activity: ConversationActivityPresentation): WorkStep {
  const mapped = KIND_STEP[activity.kind] ?? workStepVerb(activity.label);
  const duration = formatStepDuration(activity.startedAt, activity.endedAt);
  return {
    id: activity.id,
    verb: mapped.verb,
    icon: mapped.icon,
    state: activity.state,
    detail: activity.preview,
    output: activity.detail,
    ...(duration ? { meta: duration } : {}),
  };
}

export function ConversationActivity({
  activity,
  callbacks,
}: {
  activity: ConversationActivityPresentation;
  callbacks: ConversationPresentationCallbacks;
}) {
  if (activity.subagent) return <ConversationSubagentActivity agent={activity.subagent} />;
  if (activity.kind === "image_generation" && activity.state === "running") {
    return (
      <div className="flex w-fit flex-col gap-2">
        <div
          role="status"
          aria-label={activity.label}
          data-state={activity.state}
          className="image-generation-glare size-24 overflow-hidden rounded-xl border motion-reduce:animate-none"
          style={{ borderColor: "var(--border-default)", backgroundColor: "var(--bg-sunken)" }}
        />
        <Marker>
          <MarkerContent className="shimmer font-medium">{activity.label}…</MarkerContent>
        </Marker>
      </div>
    );
  }
  const accessibleLabel = activity.preview ? `${activity.label}: ${activity.preview}` : activity.label;
  return (
    <div className="group/activity min-w-0">
      <WorkStepRow
        step={activityStep(activity)}
        label={accessibleLabel}
        interactive
        verbClassName={activity.kind === "reasoning" && activity.state === "running" ? "shimmer" : undefined}
        actions={activity.copyText ? (
          <CopyAction
            text={activity.copyText}
            target={activity.kind === "command" ? "command" : "activity"}
            copyText={callbacks.copyText}
            className="opacity-0 transition-opacity group-hover/activity:opacity-100 group-focus-within/activity:opacity-100"
          />
        ) : null}
      />
    </div>
  );
}

/** Figma 3b.3 `3036:1861`: every step of the turn, 14 px apart, under the turn's work header. */
export function ConversationActivityGroup({
  activities,
  callbacks,
}: {
  activities: ConversationActivityPresentation[];
  callbacks: ConversationPresentationCallbacks;
}) {
  return (
    <div className="st-work-list">
      {activities.map((activity) => (
        <ConversationActivity key={activity.id} activity={activity} callbacks={callbacks} />
      ))}
    </div>
  );
}
