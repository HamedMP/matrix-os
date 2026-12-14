import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as CodexError from "./errors.ts";
import {
  isIncomingRequest,
  isIncomingNotification,
  isIncomingResponse,
  MAX_CONSECUTIVE_STRAY_LINES,
  MAX_INCOMING_MESSAGE_BYTES,
  decodeWireMessage,
  normalizeIncomingError,
  type CodexAppServerIncomingRequest,
  type CodexAppServerIncomingNotification,
  type CodexAppServerPatchedProtocolOptions,
  type JsonRpcResponseEnvelope,
} from "./wire.ts";
export const readInput = Effect.fnUntraced(function* (
  options: CodexAppServerPatchedProtocolOptions,
  terminationFailure: Ref.Ref<Option.Option<CodexError.CodexAppServerError>>,
  terminationSignal: Deferred.Deferred<void>,
  handleRequest: (request: CodexAppServerIncomingRequest) => Effect.Effect<void, CodexError.CodexAppServerError>,
  handleNotification: (notification: CodexAppServerIncomingNotification) => Effect.Effect<void>,
  handleResponse: (response: typeof JsonRpcResponseEnvelope.Type) => Effect.Effect<void>,
  handleTermination: (classify: () => Effect.Effect<CodexError.CodexAppServerError>) => Effect.Effect<void>,
  exitStatusOr: (
    fallback: CodexError.CodexAppServerError,
    operation: "read-input-stream",
  ) => Effect.Effect<CodexError.CodexAppServerError>,
) {
  const maxIncomingMessageBytes = options.maxIncomingMessageBytes ?? MAX_INCOMING_MESSAGE_BYTES;
  const remainder: Array<string> = [];
  let remainderBytes = 0;
  let consecutiveStrayLines = 0;
  const skipStrayLine = (error: CodexError.CodexAppServerProtocolParseError) => {
    consecutiveStrayLines += 1;
    if (consecutiveStrayLines > MAX_CONSECUTIVE_STRAY_LINES) return Effect.fail(error);
    return Effect.sync(() => console.warn("Skipped an invalid Codex protocol frame"));
  };

  const routeMessage = Effect.fnUntraced(function* (message: unknown) {
    if (Option.isSome(yield* Ref.get(terminationFailure))) return;
    if (!isIncomingRequest(message) && !isIncomingNotification(message) && !isIncomingResponse(message)) {
      return yield* skipStrayLine(CodexError.CodexAppServerProtocolParseError.fromUnroutableMessage(message));
    }
    consecutiveStrayLines = 0;
    if (isIncomingRequest(message)) return yield* handleRequest(message);
    if (isIncomingNotification(message)) return yield* handleNotification(message);
    return yield* handleResponse(message);
  });

  const handleLine = (line: string): Effect.Effect<void, CodexError.CodexAppServerError> => {
    if (line.trim().length === 0) {
      return Effect.void;
    }
    return decodeWireMessage(line).pipe(
      Effect.matchEffect({
        onFailure: skipStrayLine,
        onSuccess: routeMessage,
      }),
    );
  };

  yield* options.stdio.stdin.pipe(
    Stream.interruptWhen(Deferred.await(terminationSignal)),
    Stream.decodeText(),
    Stream.runForEach(
      Effect.fnUntraced(function* (chunk) {
        let start = 0;
        while (start < chunk.length) {
          const newline = chunk.indexOf("\n", start);
          const fragment = chunk.slice(start, newline === -1 ? chunk.length : newline);

          remainderBytes += Buffer.byteLength(fragment, "utf8");
          if (remainderBytes > maxIncomingMessageBytes) {
            remainder.length = 0;
            return yield* new CodexError.CodexAppServerTransportError({
              operation: "read-input-stream",
              cause: new Error(`Incoming message exceeded ${maxIncomingMessageBytes} bytes.`),
            });
          }
          remainder.push(fragment);
          if (newline === -1) break;
          const line = remainder.join("").replace(/\r$/, "");
          remainder.length = 0;
          remainderBytes = 0;
          yield* handleLine(line);
          start = newline + 1;
        }
      }),
    ),
    Effect.matchEffect({
      onFailure: (error) => handleTermination(() => Effect.succeed(normalizeIncomingError(error, "read-input-stream"))),
      onSuccess: () =>
        Effect.sync(() => {
          const line = remainder.join("");
          remainder.length = 0;
          return line;
        }).pipe(
          Effect.flatMap(handleLine),
          Effect.matchEffect({
            onFailure: (error) => handleTermination(() => Effect.succeed(error)),
            onSuccess: () =>
              handleTermination(() =>
                exitStatusOr(new CodexError.CodexAppServerInputStreamEndedError({}), "read-input-stream"),
              ),
          }),
        ),
    }),
    Effect.catchCause((cause) =>
      handleTermination(() =>
        Effect.succeed(
          new CodexError.CodexAppServerTransportError({
            operation: "read-input-stream",
            cause: Cause.squash(cause),
          }),
        ),
      ),
    ),
    Effect.forkScoped,
  );
});
