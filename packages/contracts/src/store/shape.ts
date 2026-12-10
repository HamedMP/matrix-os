/**
 * Which response shape a computer reads from the Store platform. Computers read platform answers
 * with strict schemas, so a field the platform adds breaks every computer that has not updated.
 * A computer that reads the additions says so on each platform Store request:
 * `x-matrix-store-shape: 2`. Without the header, or with any other value, the platform answers in
 * the first shape, exactly.
 *
 * Shape 2 adds: `releasedAt` on listings (browse, search, listing detail) and `timeZone` on
 * publisher analytics. A computer on shape 2 still reads them as optional: a platform from before
 * the header ignores it and answers in the first shape.
 *
 * A further addition takes the next number, and the platform keeps answering the lower ones.
 */
export const STORE_SHAPE_HEADER = "x-matrix-store-shape";
export const STORE_SHAPE_CURRENT = "2";

/**
 * The same agreement one hop earlier: which answer shape a Store client (the Desktop app, the Web
 * shell) reads from a computer's gateway. Clients read gateway answers with strict schemas too,
 * and the app and the computer update separately. A client that reads the additions says so on
 * each Store request to the gateway: `x-matrix-store-client-shape: 2`. Without the header, or with
 * any other value, the gateway answers in the first shape, exactly.
 *
 * Shape 2 adds: `releasedAt` on listings (home, browse, search, listing detail), `timeZone` on
 * publisher analytics, `pendingPublication` on installed apps (My apps), `pending` on update rows
 * and `org.versionId` on a blocked install plan. A client on shape 2 still reads them as optional:
 * a gateway from before the header ignores it and answers in the first shape.
 *
 * Requests go the other way: a gateway from before a request field refuses it (`invalid_request`).
 * A client may then send the request again without the field only where leaving it out cannot
 * grant anything (an install's `source`, and `baseRevision` when an org approval is switched off).
 *
 * A further addition takes the next number, and the gateway keeps answering the lower ones.
 */
export const STORE_CLIENT_SHAPE_HEADER = "x-matrix-store-client-shape";
export const STORE_CLIENT_SHAPE_CURRENT = "2";
