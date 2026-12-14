import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";

import * as Stream from "effect/Stream";

import * as CodexError from "./errors.ts";
import {
  isObject,
  isJsonRpcId,
  MAX_BUFFERED_RAW_MESSAGES,
  EXIT_STATUS_GRACE,
  encodeWireMessage,
  toProtocolMessage,
  type CodexAppServerIncomingRequest,
  type CodexAppServerIncomingNotification,
  type CodexAppServerPatchedProtocol,
  type CodexAppServerPatchedProtocolOptions,
  type CodexAppServerPendingRequest,
  type JsonRpcResponseEnvelope,
} from "./wire.ts";
import { readInput } from "./reader.ts";
export const makeCodexAppServerPatchedProtocol = Effect.fn("makeCodexAppServerPatchedProtocol")(function* (
  options: CodexAppServerPatchedProtocolOptions,
): Effect.fn.Return<CodexAppServerPatchedProtocol, never, Scope.Scope> {
  const protocolScope = yield* Scope.Scope;
  const requestHandlerScope = yield* Scope.fork(protocolScope, "parallel");
  const outgoing = yield* Queue.unbounded<string, Cause.Done<void>>();
  const incomingNotifications = yield* Queue.sliding<CodexAppServerIncomingNotification>(MAX_BUFFERED_RAW_MESSAGES);
  const incomingRequests = yield* Queue.sliding<CodexAppServerIncomingRequest>(MAX_BUFFERED_RAW_MESSAGES);
  const pending = yield* Ref.make(new Map<string, CodexAppServerPendingRequest>());
  const nextRequestId = yield* Ref.make(1);
  const terminationHandled = yield* Ref.make(false);
  const terminationFailure = yield* Ref.make(Option.none<CodexError.CodexAppServerError>());
  const terminationSignal = yield* Deferred.make<void>();
  const activeRequestHandlers = yield* Ref.make(0);
  const requestHandlers = yield* FiberMap.make<string | number>().pipe(Scope.provide(requestHandlerScope));

  const failAllPending = (error: CodexError.CodexAppServerError) =>
    Ref.get(pending).pipe(
      Effect.flatMap((current) =>
        Effect.forEach([...current.values()], ({ deferred }) => Deferred.fail(deferred, error), {
          discard: true,
        }),
      ),
      Effect.andThen(Ref.set(pending, new Map())),
    );

  const handleTermination = (classify: () => Effect.Effect<CodexError.CodexAppServerError>) =>
    Ref.modify(terminationHandled, (handled) => {
      if (handled) {
        return [Effect.void, true] as const;
      }
      return [
        Effect.gen(function* () {
          const error = yield* classify();
          yield* Ref.set(terminationFailure, Option.some(error));
          yield* failAllPending(error);
          yield* Queue.end(outgoing);
          yield* Deferred.succeed(terminationSignal, undefined);
          yield* Scope.close(requestHandlerScope, Exit.void).pipe(
            Effect.forkIn(protocolScope, { startImmediately: true }),
            Effect.asVoid,
          );
          if (options.onTermination) {
            yield* options.onTermination(error);
          }
        }),
        true,
      ] as const;
    }).pipe(Effect.flatten);

  const exitStatusOr = (
    fallback: CodexError.CodexAppServerError,
    operation: "read-input-stream" | "write-output-stream",
  ) =>
    options.terminationError === undefined
      ? Effect.succeed(fallback)
      : options.terminationError.pipe(
          Effect.timeoutOrElse({
            duration: EXIT_STATUS_GRACE,
            orElse: () => Effect.succeed(fallback),
          }),

          Effect.catchDefect((cause) =>
            Effect.succeed(new CodexError.CodexAppServerTransportError({ operation, cause })),
          ),
        );

  const offerOutgoing = Effect.fnUntraced(function* (message: Record<string, unknown>) {
    const failure = yield* Ref.get(terminationFailure);
    if (Option.isSome(failure)) return yield* failure.value;

    const encoded = yield* encodeWireMessage(message);
    const accepted = yield* Queue.offer(outgoing, encoded);
    if (!accepted) {
      const closed = yield* Ref.get(terminationFailure);
      return yield* Option.getOrElse(closed, () => new CodexError.CodexAppServerInputStreamEndedError({}));
    }
  });

  const removePending = (requestId: string) =>
    Ref.update(pending, (current) => {
      if (!current.has(requestId)) {
        return current;
      }
      const next = new Map(current);
      next.delete(requestId);
      return next;
    });

  const resolvePending = (
    requestId: string,
    handler: (pendingRequest: CodexAppServerPendingRequest) => Effect.Effect<void>,
  ) =>
    Ref.modify(pending, (current) => {
      const pendingRequest = current.get(requestId);
      if (!pendingRequest) {
        return [Effect.void, current] as const;
      }
      const next = new Map(current);
      next.delete(requestId);
      return [handler(pendingRequest), next] as const;
    }).pipe(Effect.flatten);

  const respond = (requestId: string | number, result: unknown) =>
    offerOutgoing(toProtocolMessage(requestId, { result }));

  const respondError = (requestId: string | number, error: CodexError.CodexAppServerRequestError) =>
    offerOutgoing(toProtocolMessage(requestId, { error: error.toProtocolError() }));

  const handleResponse = (response: typeof JsonRpcResponseEnvelope.Type) => {
    const requestId = String(response.id);
    const protocolError = response.error;
    if (protocolError !== undefined) {
      return resolvePending(requestId, ({ deferred, method }) =>
        Deferred.fail(
          deferred,
          CodexError.CodexAppServerRequestError.fromProtocolError(protocolError, method, requestId),
        ),
      );
    }
    return resolvePending(requestId, ({ deferred }) => Deferred.succeed(deferred, response.result));
  };

  const handleRequest = (request: CodexAppServerIncomingRequest) =>
    Queue.offer(incomingRequests, request).pipe(
      Effect.flatMap(() => {
        const handler = options.onRequest;
        if (!handler) return Effect.void;

        return Ref.modify(activeRequestHandlers, (count) =>
          count >= MAX_BUFFERED_RAW_MESSAGES ? [false, count] : [true, count + 1],
        ).pipe(
          Effect.flatMap((accepted) => {
            if (!accepted) {
              return respondError(
                request.id,
                CodexError.CodexAppServerRequestError.overloaded("Too many Codex requests are already active."),
              );
            }

            return Effect.suspend(() => handler(request)).pipe(
              Effect.catchDefect(() => Effect.fail(CodexError.CodexAppServerRequestError.internalError())),
              Effect.matchEffect({
                onFailure: (error) =>
                  respondError(
                    request.id,
                    CodexError.CodexAppServerRequestError.fromAppServerError(error, request.method),
                  ),
                onSuccess: (result) => respond(request.id, result),
              }),
              Effect.ensuring(Ref.update(activeRequestHandlers, (count) => Math.max(0, count - 1))),
              Effect.catch((error) =>
                handleTermination(() => Effect.succeed(error)).pipe(Effect.forkIn(protocolScope), Effect.asVoid),
              ),
              FiberMap.run(requestHandlers, request.id),
              Effect.asVoid,
            );
          }),
        );
      }),
      Effect.asVoid,
    );

  const releaseResolvedRequest = (notification: CodexAppServerIncomingNotification) =>
    notification.method === "serverRequest/resolved" &&
    isObject(notification.params) &&
    isJsonRpcId(notification.params.requestId)
      ? FiberMap.remove(requestHandlers, notification.params.requestId)
      : Effect.void;

  const handleNotification = (notification: CodexAppServerIncomingNotification) =>
    releaseResolvedRequest(notification).pipe(
      Effect.andThen(Queue.offer(incomingNotifications, notification)),
      Effect.andThen(options.onNotification ? options.onNotification(notification) : Effect.void),
      Effect.asVoid,
    );

  yield* readInput(
    options,
    terminationFailure,
    terminationSignal,
    handleRequest,
    handleNotification,
    handleResponse,
    handleTermination,
    exitStatusOr,
  );
  yield* Stream.fromQueue(outgoing).pipe(
    Stream.run(options.stdio.stdout()),
    Effect.catchCause((cause) =>
      handleTermination(() =>
        exitStatusOr(
          new CodexError.CodexAppServerTransportError({
            operation: "write-output-stream",
            cause: Cause.squash(cause),
          }),
          "write-output-stream",
        ),
      ),
    ),
    Effect.forkScoped,
  );

  const request = Effect.fn("CodexAppServerProtocol.request")(function* (method: string, payload?: unknown) {
    const requestId = yield* Ref.modify(nextRequestId, (current) => [current, current + 1] as const);
    const attributes = {
      "rpc.system": "jsonrpc",
      "rpc.method": method,
      "rpc.request_id": requestId,
    };
    yield* Effect.annotateCurrentSpan(attributes);
    const deferred = yield* Deferred.make<unknown, CodexError.CodexAppServerError>();
    return yield* Effect.acquireUseRelease(
      Ref.update(pending, (current) => new Map(current).set(String(requestId), { deferred, method })),
      () =>
        Effect.gen(function* () {
          yield* offerOutgoing({
            id: requestId,
            method,
            ...(payload !== undefined ? { params: payload } : {}),
          }).pipe(Effect.withSpan("CodexAppServerProtocol.request.enqueue", { attributes }));

          return yield* Deferred.await(deferred).pipe(
            Effect.withSpan("CodexAppServerProtocol.request.awaitResponse", { attributes }),
          );
        }),
      () => removePending(String(requestId)),
    );
  });

  const notify = (method: string, payload?: unknown) =>
    offerOutgoing({
      method,
      ...(payload !== undefined ? { params: payload } : {}),
    });

  return {
    incomingNotifications: Stream.fromQueue(incomingNotifications),
    incomingRequests: Stream.fromQueue(incomingRequests),
    request,
    notify,
    respond,
    respondError,
  } satisfies CodexAppServerPatchedProtocol;
});
