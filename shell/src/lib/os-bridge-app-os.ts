import { MATRIX_APP_OS_SOURCE } from "@matrix-os/contracts/app-os";

/**
 * Source of the App OS client in the injected bridge script: an expression
 * whose value has `os` and the typed helpers such as `terminal`. Each call and
 * stream uses its own MessagePort. `AppOsFrameBridge` is the other end, and
 * counts each event until this script confirms it with an `ack`.
 *
 * It runs inside the bridge closure and uses `app` and `appOsIdentity`.
 * There is no timeout here, because the owner may be reading
 * a prompt: the host always answers while the document is open.
 */
export function buildAppOsBridgeSource(): string {
  return `(function() {
    ${MATRIX_APP_OS_SOURCE}
    function connect(payload, onMessage) {
      var channel = new MessageChannel();
      channel.port1.onmessage = onMessage;
      window.parent.postMessage({ type: "os:app-os", app: app, documentKey: appOsIdentity.key, documentId: appOsIdentity.id, payload: payload }, "*", [channel.port2]);
      return channel.port1;
    }
    function request(payload) {
      return new Promise(function(resolve) {
        var port = connect(payload, function(e) { port.close(); resolve(e.data); });
      });
    }
    return createMatrixAppOs({
      describe: function() { return request({ kind: "describe" }); },
      call: function(operation, input) { return request({ kind: "call", operation: operation, input: input }); },
      open: function(operation, input, handlers) {
        return new Promise(function(resolve, reject) {
          var port = connect({ kind: "open", operation: operation, input: input }, function(e) {
            var message = e.data;
            if (message.type === "event") {
              handlers.onEvent(message.event);
              port.postMessage({ type: "ack" });
            } else if (message.type === "opened") resolve({
              send: function(frame) { port.postMessage({ type: "data", frame: frame }); },
              close: function() { port.postMessage({ type: "close" }); port.close(); }
            });
            else {
              port.close();
              if (message.type === "error") reject(message.error);
              else handlers.onClose(message.reason);
            }
          });
        });
      }
    });
  })()`;
}
