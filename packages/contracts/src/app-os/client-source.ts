import { APP_OS_HELPER_NAMESPACES } from "#app-os/client";
import { APP_OS_OPERATIONS } from "#app-os/operations";
import {
  APP_OS_CLOSE_REASONS,
  APP_OS_DESCRIBED_OPERATIONS,
  APP_OS_ERROR_MESSAGES,
  APP_OS_HOST_OPERATIONS,
  APP_OS_HOST_OPERATION_PREFIX,
  APP_OS_OPENING_EVENTS,
  APP_OS_OPERATION_NAME_MAX_CHARS,
  APP_OS_OPERATION_NAME_PATTERN,
  APP_OS_OPERATION_STATES,
  APP_OS_VERSION,
  MAX_APP_OS_CALL_INPUT_BYTES,
  MAX_APP_OS_SEND_BYTES,
  MAX_APP_OS_SNAPSHOT_BYTES,
  MAX_APP_OS_STREAM_BUFFER_BYTES,
  isAppOsAppOperationName,
} from "#app-os/protocol";
import { APP_OS_SCOPE_NAMES } from "#app-os/scopes";

const kinds = Object.fromEntries(Object.entries(APP_OS_OPERATIONS)
  .filter(([name]) => isAppOsAppOperationName(name)).map(([name, { kind }]) => [name, kind]));

/**
 * `createMatrixAppOs` as a page script for a sandboxed iframe, an Electron app
 * view or a React Native WebView. It is a function declaration in plain ES5
 * plus Promise: no module loader, encoder, storage or network.
 */
export const MATRIX_APP_OS_SOURCE = `function createMatrixAppOs(transport) {
  var kinds = ${JSON.stringify(kinds)};
  var messages = ${JSON.stringify(APP_OS_ERROR_MESSAGES)};
  var reasons = ${JSON.stringify(APP_OS_CLOSE_REASONS)};
  var states = ${JSON.stringify(APP_OS_OPERATION_STATES)};
  var scopes = ${JSON.stringify(APP_OS_SCOPE_NAMES)};
  var namespaces = ${JSON.stringify(APP_OS_HELPER_NAMESPACES)};

  function isRecord(value) { return typeof value === "object" && value !== null; }
  function hasOwn(object, key) { return typeof key === "string" && Object.prototype.hasOwnProperty.call(object, key); }
  var errorKinds = ["TypeError", "RangeError", "SyntaxError", "AbortError", "TimeoutError", "AppOsError"];
  function warn(what, error) { console.warn("[app-os] " + what, isRecord(error) && errorKinds.indexOf(error.name) >= 0 ? error.name : "Error"); }

  function appOsError(code, scope) {
    var error = new Error(messages[code]);
    error.name = "AppOsError";
    error.code = code;
    if (scope !== undefined) error.scope = scope;
    return error;
  }

  function errorFrom(value) {
    if (!isRecord(value)) return appOsError("unavailable");
    var code = hasOwn(messages, value.code) ? value.code : undefined;
    if (code === undefined) {
      for (var known in messages) if (hasOwn(messages, known) && messages[known] === value.message) code = known;
    }
    return appOsError(code === undefined ? "unavailable" : code, scopes.indexOf(value.scope) >= 0 ? value.scope : undefined);
  }

  var hostOnly = ${JSON.stringify(APP_OS_HOST_OPERATIONS)};
  var namePattern = new RegExp(${JSON.stringify(APP_OS_OPERATION_NAME_PATTERN.source)});
  function isAppName(name) {
    return !(typeof name !== "string" || name.length > ${APP_OS_OPERATION_NAME_MAX_CHARS} || !namePattern.test(name)
      || name.indexOf(${JSON.stringify(APP_OS_HOST_OPERATION_PREFIX)}) === 0 || hostOnly.indexOf(name) >= 0);
  }
  function requireName(name) { if (!isAppName(name)) throw appOsError("invalid_request"); }

  function utf8Bytes(text) {
    var bytes = 0;
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code < 0xdc00 && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) { bytes += 4; i++; }
      else bytes += 3;
    }
    return bytes;
  }

  function jsonCopy(value, maxBytes) {
    var text;
    try { text = JSON.stringify(value); } catch (error) { warn("payload rejected", error); }
    if (text === undefined) throw appOsError("invalid_request");
    if (utf8Bytes(text) > maxBytes) throw appOsError("too_large");
    return JSON.parse(text);
  }

  function heldCost(event) {
    try { return utf8Bytes(JSON.stringify(event) || ""); }
    catch (error) { warn("event rejected", error); return Infinity; }
  }

  /** Runs now, so the input is copied before the app can change it. A throw becomes a rejection. */
  function attempt(work) { return new Promise(function(resolve) { resolve(work()); }); }

  function describe() {
    return attempt(function() { return transport.describe(); }).then(null, function(error) {
      warn("describe failed", error);
      return null;
    }).then(function(reply) {
      var entries = isRecord(reply) && Array.isArray(reply.operations) ? reply.operations.slice(0, ${APP_OS_DESCRIBED_OPERATIONS}) : [];
      var names = [];
      entries.concat(Object.keys(kinds).map(function(name) { return { name: name }; })).forEach(function(entry) {
        if (isRecord(entry) && isAppName(entry.name) && names.indexOf(entry.name) < 0) names.push(entry.name);
      });
      return {
        version: ${APP_OS_VERSION},
        operations: names.slice(0, ${APP_OS_DESCRIBED_OPERATIONS}).map(function(name) {
          var entry = entries.filter(function(candidate) { return isRecord(candidate) && candidate.name === name; })[0];
          return { name: name, state: entry && states.indexOf(entry.state) >= 0 ? entry.state : "unavailable" };
        })
      };
    });
  }

  function call(name, input) {
    return attempt(function() {
      requireName(name);
      var payload = jsonCopy(input === undefined ? {} : input, ${MAX_APP_OS_CALL_INPUT_BYTES});
      return attempt(function() { return transport.call(name, payload); })
        .then(null, function(error) { throw errorFrom(error); });
    }).then(function(reply) {
      if (isRecord(reply) && reply.ok === true && reply.result !== undefined) return reply.result;
      throw errorFrom(isRecord(reply) ? reply.error : null);
    });
  }

  function subscribe(name, input, handlers) {
    var closed = false;
    var ended = null;
    var released = false;
    var held = [];
    var heldBytes = 0;
    var heldSnapshot = false;
    function fits(event) {
      if (!held) return true;
      if (held.length >= ${APP_OS_OPENING_EVENTS}) return false;
      var cost = heldCost(event);
      if (!heldSnapshot && isRecord(event) && event.type === "snapshot") {
        heldSnapshot = true;
        return cost <= ${MAX_APP_OS_SNAPSHOT_BYTES};
      }
      heldBytes += cost;
      return heldBytes <= ${MAX_APP_OS_STREAM_BUFFER_BYTES};
    }
    function abandon() { ended = "unavailable"; held = held && []; }
    var flooded = false;
    function notify(method, value) {
      var failed = function(error) { warn("app handler failed", error); };
      try { if (handlers && typeof handlers[method] === "function") Promise.resolve(handlers[method](value)).then(null, failed); }
      catch (error) { failed(error); }
    }
    function finish(reason, release) {
      if (closed) return;
      closed = true;
      var tell = function() { notify("onClose", reasons.indexOf(reason) >= 0 ? reason : "unavailable"); };
      var released = release && release();
      if (released) released.then(tell); else tell();
    }
    function deliver(step) { if (held) held.push(step); else step(); }
    return attempt(function() {
      requireName(name);
      var payload = jsonCopy(input === undefined ? {} : input, ${MAX_APP_OS_SEND_BYTES});
      return attempt(function() {
        return transport.open(name, payload, {
          onEvent: function(event) {
            if (ended !== null) return;
            if (!fits(event)) { abandon(); flooded = true; return; }
            deliver(function() { if (!closed) notify("onEvent", event); });
          },
          onClose: function(reason) {
            released = true;
            if (ended !== null) return;
            ended = reason;
            deliver(function() { finish(reason); });
          }
        });
      }).then(null, function(error) { abandon(); throw errorFrom(error); });
    }).then(function(stream) {
      return new Promise(function(resolve) { setTimeout(function() { resolve(stream); }, 0); });
    }).then(function(stream) {
      if (ended !== null && ended !== "ended") {
        var code = ended;
        abandon();
        closeStream();
        throw errorFrom({ code: code });
      }
      setTimeout(function() {
        while (held.length > 0) held.shift()();
        held = null;
        if (flooded) finish("overflow", closeStream);
      }, 0);
      function closeStream() {
        if (released) return;
        released = true;
        var failed = function(error) { warn("close failed", error); };
        try {
          var result = stream.close();
          if (isRecord(result) && typeof result.then === "function") return Promise.resolve(result).then(function() {}, failed);
        } catch (error) { failed(error); }
      }
      return Object.freeze({
        send: function(frame) {
          if (closed || ended !== null) throw appOsError("unavailable");
          var payload = jsonCopy(frame, ${MAX_APP_OS_SEND_BYTES});
          var failed = function(error) { warn("send failed", error); if (ended === null) finish("unavailable", closeStream); };
          try { Promise.resolve(stream.send(payload)).then(null, failed); } catch (error) { failed(error); }
        },
        close: function() {
          finish("closed", closeStream);
        }
      });
    });
  }

  function helper(name) {
    return kinds[name] === "call"
      ? function(input) { return call(name, input); }
      : function(input, handlers) { return subscribe(name, input, handlers); };
  }

  var api = { os: Object.freeze({
    describe: describe, call: call, subscribe: subscribe, dynamic: Object.freeze({ call: call, subscribe: subscribe })
  }) };
  Object.keys(kinds).forEach(function(name) {
    var path = name.split(".");
    if (namespaces.indexOf(path[0]) < 0) return;
    var target = api;
    for (var i = 0; i < path.length - 1; i++) target = target[path[i]] = target[path[i]] || {};
    target[path[path.length - 1]] = helper(name);
  });
  return api;
}`;
