import { ComputerMark } from "../primitives/ComputerMark.js";
import { computerIdentityStore, useComputerIdentity } from "./computer-identity-store.js";

/**
 * A computer's mark that opens its Icon and color picker (Figma section 89), for Settings › Computers rows and the
 * computer page. Without a signed-in identity store (or This Mac without a device key) it is the plain mark.
 */
export function ComputerIdentityMarkButton({ computerId, name, size = "lg" }: { computerId: string; name: string; size?: "sm" | "lg" }) {
  const identity = useComputerIdentity(computerId);
  if (!computerIdentityStore.editable(computerId)) return <ComputerMark identity={identity} size={size} />;
  return (
    <button type="button" className="st-computer-mark-button" aria-label={`Change icon and color for ${name}`} title="Icon and color"
      onClick={() => computerIdentityStore.open(computerId, name)}>
      <ComputerMark identity={identity} size={size} />
    </button>
  );
}
