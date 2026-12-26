import {
  OFFICE_BRIDGE_REPLY_SCHEMAS,
  OFFICE_HOME_BRIDGE_PATH,
  OFFICE_HOME_ERROR_MESSAGES,
  OFFICE_HOME_ERROR_STATUS,
  OFFICE_HOME_IMPORT_MAX_BYTES,
  OFFICE_HOME_REPLY_MAX_BYTES,
  OFFICE_HOME_TIMEOUT_MS,
  OfficeBridgeAnyInputSchema,
  OfficeBridgeRequestSchema,
  OfficeHomeErrorBodySchema,
  officeBridgeRequestBytes,
  type OfficeBridgeAnyKind,
} from "@matrix-os/contracts/office-home";

/** The frame waits a little longer than the parent so the parent's own timeout reply arrives first. */
const FRAME_TIMEOUT_MS = OFFICE_HOME_TIMEOUT_MS + 5_000;

export { OFFICE_HOME_BRIDGE_PATH, OFFICE_HOME_IMPORT_MAX_BYTES as MAX_OFFICE_HOME_REQUEST_BYTES, OFFICE_HOME_TIMEOUT_MS };

/**
 * Source of the `MatrixOS.officeHome` expression in the injected bridge
 * script (spec 2788 §5). It mirrors `createOfficeHomeClient` from the
 * contracts without Zod, because the frame has no module loader. It runs
 * inside the bridge closure and uses `parentFetch` from it. The trusted parent
 * binds the app identity and re-validates every input and reply.
 */
export function buildOfficeHomeBridgeSource(): string {
  return `(function() {
      var officePath = ${JSON.stringify(OFFICE_HOME_BRIDGE_PATH)};
      var officeMessages = ${JSON.stringify(OFFICE_HOME_ERROR_MESSAGES)};
      var officeStatus = ${JSON.stringify(OFFICE_HOME_ERROR_STATUS)};
      function hasOwn(object, key) { return Object.prototype.hasOwnProperty.call(object, key); }
      function officeError(code) {
        var known = hasOwn(officeMessages, code) ? code : "unavailable";
        var error = new Error(officeMessages[known]);
        error.name = "OfficeHomeBridgeError";
        error.code = known;
        return error;
      }
      function codeForStatus(status) {
        for (var code in officeStatus) if (hasOwn(officeStatus, code) && officeStatus[code] === status) return code;
        return "unavailable";
      }
      function request(input) {
        return parentFetch(officePath, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input)
        }, ${FRAME_TIMEOUT_MS}).then(function(response) { return response.json(); }, function(error) {
          throw officeError(error && typeof error.status === "number" ? codeForStatus(error.status) : "unavailable");
        }).then(function(reply) {
          if (!reply || typeof reply !== "object") throw officeError("unavailable");
          if (reply.error && typeof reply.error === "object") throw officeError(reply.error.code);
          return reply;
        });
      }
      function withKind(kind, fields) {
        var input = { kind: kind };
        if (fields && typeof fields === "object") for (var key in fields) if (hasOwn(fields, key) && fields[key] !== undefined) input[key] = fields[key];
        return input;
      }
      return Object.freeze({
        enabled: function() { return request({ kind: "home.enabled" }); },
        list: function(options) { return request(withKind("home.list", options)); },
        touch: function(options) { return request(withKind("home.touch", options)); },
        pin: function(options) { return request(withKind("home.pin", options)); },
        remove: function(options) { return request(withKind("home.remove", options)); },
        restore: function(options) { return request(withKind("home.restore", options)); },
        import: function(entries) { return request({ kind: "home.import", entries: entries }); },
        thumbnail: function(path) { return request({ kind: "thumbnail", path: path }); }
      });
    })()`;
}

function utf8BytesWithin(text: string, maxBytes: number): boolean {
  if (text.length > maxBytes) return false;
  return text.length * 3 <= maxBytes || new TextEncoder().encode(text).length <= maxBytes;
}

/** Kind of each bound office request, so the reply is checked against the right schema. */
const officeRequestKinds = new WeakMap<RequestInit, OfficeBridgeAnyKind>();

/**
 * Binds the trusted app identity to an office home request. The app sends
 * only the input; any `app` it names is dropped. Only Docs and Sheets may use
 * the office bridge; any other app is refused here before a request is made.
 */
export function prepareAppOfficeRequest(app: string, init: RequestInit): RequestInit {
  if (init.method !== "POST" || typeof init.body !== "string" || !utf8BytesWithin(init.body, OFFICE_HOME_IMPORT_MAX_BYTES)) {
    throw new Error("Invalid office request");
  }
  const raw: unknown = JSON.parse(init.body);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid office request");
  const candidate: Record<string, unknown> = { ...raw };
  delete candidate.app;
  // The app and the input are checked together: Calendar and Mail may only ask whether the home is on.
  const { input } = OfficeBridgeRequestSchema.parse({ app, input: candidate });
  const body = JSON.stringify({ app, input });
  if (!utf8BytesWithin(body, officeBridgeRequestBytes(input.kind))) throw new Error("Invalid office request");
  const bound: RequestInit = { method: "POST", headers: { "content-type": "application/json" }, body };
  officeRequestKinds.set(bound, input.kind);
  return bound;
}

function officeKindOf(init: RequestInit): OfficeBridgeAnyKind {
  const known = officeRequestKinds.get(init);
  if (known) return known;
  if (typeof init.body !== "string") throw new Error("Invalid office request");
  const parsed: unknown = JSON.parse(init.body);
  if (!parsed || typeof parsed !== "object" || !("input" in parsed)) throw new Error("Invalid office request");
  return OfficeBridgeAnyInputSchema.parse(parsed.input).kind;
}

/**
 * A success reply must match its kind's schema; anything else is refused. A
 * failure reply passes on only as the contract's error body.
 */
export async function readAppOfficeResponse(response: Response, init: RequestInit, readBoundedJson: (response: Response, maxBytes: number) => Promise<unknown>): Promise<unknown> {
  const kind = officeKindOf(init);
  if (!response.ok) {
    try {
      const failure = OfficeHomeErrorBodySchema.safeParse(await readBoundedJson(response, OFFICE_HOME_REPLY_MAX_BYTES));
      return failure.success ? failure.data : null;
    } catch (error: unknown) {
      console.warn("[app-bridge] office error body unavailable", error instanceof Error ? error.name : "UnknownError");
      return null;
    }
  }
  return OFFICE_BRIDGE_REPLY_SCHEMAS[kind].parse(await readBoundedJson(response, OFFICE_HOME_REPLY_MAX_BYTES));
}
