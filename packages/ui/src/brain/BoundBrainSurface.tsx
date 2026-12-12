import { computerBindingKey, useComputerBinding, useComputerClient, type ComputerBinding } from "../computers/computer-binding.js";
import { BrainSurface, type BrainSurfaceProps } from "./BrainSurface.js";
import { createBrainClient } from "./brain-client.js";

function createBoundBrainClient(binding: ComputerBinding) {
  return createBrainClient({
    fetch(path, { method, body, signal }) {
      if (method !== "GET" && method !== "PUT" && method !== "POST" && method !== "PATCH" && method !== "DELETE") {
        throw new TypeError("Unsupported Brain request method");
      }
      const payload: unknown = body === undefined ? undefined : JSON.parse(body);
      return binding.request(path, { method, body: payload, signal, expectedTarget: true, timeoutMs: 40_000 });
    },
    openStream: (path, signal) => binding.request(path, { signal, expectedTarget: true, timeoutMs: 10 * 60_000 }),
  });
}

/** Studio vaults follow the authenticated host selection, including its connection generation. */
export function BoundBrainSurface(props: Omit<BrainSurfaceProps, "client" | "computerName">) {
  const state = useComputerBinding();
  const client = useComputerClient("brain-vault", createBoundBrainClient);
  if (!client || state.status !== "bound") {
    const connecting = state.status === "connecting";
    return <div className="mxb-root mxb-root--studio ph-no-capture" aria-busy={connecting}>
      <div className="mxb-empty" role="status">
        <p className="mxb-empty__body">{connecting ? "Connecting to Brain…" : "Brain couldn't connect to this computer."}</p>
      </div>
    </div>;
  }
  const { binding } = state;
  return <BrainSurface key={computerBindingKey(binding)} client={client} computerName="this computer" {...props} />;
}
