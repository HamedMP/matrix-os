export const OUTLOOK_ACCOUNT_PREFIX = "matrix_outlook_";

// Reserve even malformed Matrix references at the legacy boundary. A valid
// grant still requires the exact connection ID and service in the store.
export const isOutlookAccountId = (id: string) => id.startsWith(OUTLOOK_ACCOUNT_PREFIX);
