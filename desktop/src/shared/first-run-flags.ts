/** Only this public relay read bypasses native account credentials. Support keeps its own path. */
export const FIRST_RUN_FLAGS_PATH = "/relay/flags/";
export const FIRST_RUN_FLAGS_MARKER = "matrix_first_run";
export const FIRST_RUN_FLAGS_ENDPOINT = `${FIRST_RUN_FLAGS_PATH}?v=2&${FIRST_RUN_FLAGS_MARKER}=1`;
