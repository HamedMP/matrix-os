/** Budgets for a complete PR patch and its private read-only model request. */
export const SLACK_PR_REVIEW_MAX_FILES = 50;
export const SLACK_PR_REVIEW_MAX_PATCH_BYTES = 144 * 1024;
export const SLACK_PR_REVIEW_MAX_REFERENCE_BYTES = 148 * 1024;
export const SLACK_PR_REVIEW_MAX_INFERENCE_BYTES = 192 * 1024;

/** Fixed server-authored input saved with an automated Slack review. */
export const ROUTED_REVIEW_INSTRUCTION = "Review the supplied GitHub patch. Give a file-specific verdict in English in this private Chat.";
