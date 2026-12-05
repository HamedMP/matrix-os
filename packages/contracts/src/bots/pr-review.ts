/** GitHub's pull-request files endpoint returns at most 3,000 entries. */
export const GITHUB_PR_FILES_ENDPOINT_MAX_FILES = 3_000;
// Each smaller size divides the previous size so verified pages retain their offset.
export const SLACK_PR_REVIEW_GITHUB_PAGE_SIZES = [50, 25, 5, 1] as const;
export const SLACK_PR_REVIEW_FILES_PER_PAGE = SLACK_PR_REVIEW_GITHUB_PAGE_SIZES[0];
export const SLACK_PR_REVIEW_GITHUB_PAGE_BYTES = 256 * 1024;

/** Budgets for a complete PR patch and its private read-only model request. */
export const SLACK_PR_REVIEW_MAX_PATCH_BYTES = 144 * 1024;
export const SLACK_PR_REVIEW_MAX_REFERENCE_BYTES = 148 * 1024;
export const SLACK_PR_REVIEW_MAX_INFERENCE_BYTES = 192 * 1024;

/** Fixed server-authored input saved with an automated Slack review. */
export const ROUTED_REVIEW_INSTRUCTION = "Review the supplied GitHub patch. Give a file-specific verdict in English in this private Chat.";
