/**
 * Slugs of the apps Matrix ships in the OS home template (`home/apps/**`).
 * Share (Matrix.page publishing and organization sharing) is for apps the owner
 * built, so these never start sharing; one shared earlier keeps a stop-only Share
 * until it is taken down. `tests/ui/default-app-share.test.ts` keeps this list
 * equal to the shipped manifests.
 */
export const MATRIX_DEFAULT_APP_SLUGS: ReadonlySet<string> = new Set([
  "2048",
  "app-gallery",
  "backgammon",
  "birthdays",
  "brain-people",
  "brain-subscriptions",
  "calculator",
  "calendar",
  "chess",
  "chores",
  "clock",
  "docs",
  "events",
  "expense-tracker",
  "games",
  "mail",
  "minesweeper",
  "notes",
  "pomodoro",
  "profile",
  "resource-manager",
  "sheets",
  "snake",
  "social",
  "solitaire",
  "stickies",
  "task-manager",
  "tetris",
  "todo",
  "weather",
  "whiteboard",
  "widgets",
  "win-sticky-notes",
  "winxp-minesweeper",
]);

/** Whether an app may start new sharing: only apps the owner built. */
export function isShareableAppSlug(slug: string): boolean {
  return !MATRIX_DEFAULT_APP_SLUGS.has(slug);
}
