import { createContext, useContext } from "react";
import { Dialog, type DialogProps } from "../../Dialog.js";

export const DiscoveryStudioContext = createContext(false);

export function DiscoverDialog(props: DialogProps) {
  const studio = useContext(DiscoveryStudioContext);
  return <Dialog {...props} tone={studio ? "studio" : props.tone} />;
}
