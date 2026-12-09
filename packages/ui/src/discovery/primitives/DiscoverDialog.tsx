import { useContext } from "react";
import { Dialog, type DialogProps } from "../../Dialog.js";
import { DiscoveryStudioContext } from "./studio-context.js";

export function DiscoverDialog(props: DialogProps) {
  const studio = useContext(DiscoveryStudioContext);
  return <Dialog {...props} tone={studio ? "studio" : props.tone} />;
}
