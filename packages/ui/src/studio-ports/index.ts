/** Figma 17.3 Ports: status-bar segment, popover and the shared reader the Browser preview uses. */
export { PortsPopover, PortsStatusSegment } from "./PortsStatusSegment.js";
export { listStudioPorts, registerStudioPortsLoader, type StudioPortsLoader } from "./ports-client.js";
export { registerPortsStatusSegment, type PortsSegmentHost } from "./register-ports-segment.js";
