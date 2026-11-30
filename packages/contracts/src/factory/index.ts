/**
 * Software factory contracts (spec 2730). Node consumers (gateway, platform,
 * kernel, CLI) import `@matrix-os/contracts/factory`; browser code imports
 * `@matrix-os/contracts/factory/client`, which omits the `node:crypto` envelope.
 *
 * - ids: prefixed ids (`emp_`, `run_`, `stg_`, `thr_`, `msg_`, `q_`), slugs, repo/ref/provider id patterns, actor refs.
 * - codes: stable error codes and their fixed copy.
 * - files: `matrix.factory/v1` and `matrix.role/v1` schemas, `validateFactoryGraph`, PR template helpers.
 * - records: statuses, `CostBasis`, limits, wire DTOs.
 * - messages: the relay message union and per-role allowlists.
 * - envelope: HMAC-SHA256 delivery envelopes with a 5-minute window and nonce LRU.
 * - commands: `parseFactoryCommand`.
 * - routes / local-routes / platform-routes: request and response schemas.
 */
export * from "./client.js";
export * from "./envelope.js";
