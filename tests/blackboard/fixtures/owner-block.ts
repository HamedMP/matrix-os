// A rung-3 request no built-in block meets ("a radial clock that shows my
// meetings as arcs"), as the kernel would make it.
import type { OwnerBlockManifest } from "@matrix-os/contracts/blackboard";

export function radialClockManifest(overrides: Partial<OwnerBlockManifest> = {}): OwnerBlockManifest {
  return {
    type: "owner.radial-clock",
    version: 1,
    category: "data",
    summary: "A clock face with today's meetings drawn as arcs",
    props: { type: "object", properties: { label: { type: "string" } } },
    binds: { meetings: "rows<{title: string, start: date, end: date}>" },
    events: { select: { type: "object", properties: { row: { type: "object" } } } },
    size: { minSpan: 4, idealSpan: 6, minHeight: 240 },
    use: ["Meetings across one day"],
    avoid: ["More than one day"],
    empty: "No meetings today",
    a11y: { role: "img", label: "Meeting clock" },
    scopes: [],
    capabilities: [],
    ...overrides,
  };
}

export const RADIAL_CLOCK_SOURCE = `export default function RadialClock({ data, emit }) {
  const meetings = data.meetings || [];
  return <ul>{meetings.map((row) => <li key={row.title}><button onClick={() => emit("select", { row })}>{row.title}</button></li>)}</ul>;
}
`;
