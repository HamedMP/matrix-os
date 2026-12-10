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
