export const examples = [
  <div className="bg-chrome text-body rounded-sm h-row" />,
  <div className="border-x text-sm rounded-2xl p-1.5 w-1/2 bg-cover hover:text-center" />,
  <div className="bg-status-working-tint text-muted-foreground ring-ring/50" />,
  <div className="hover:bg-neutral-100" />, // flag raw-color
  <div className="sm:text-blue-500/80" />, // flag raw-color
  <div className="border-[#ffffff]" />, // flag raw-color
  <div className="bg-surface-base" />, // flag unknown-token
  <div className="text-content-primary" />, // flag unknown-token
  <div className="rounded-huge" />, // flag unknown-token
  <div className="h-rowx" />, // flag unknown-token
  <button>Save</button>, // flag raw-element
  <Action tone="major">Save</Action>,
  <Action tone={"major"}>Go</Action>, // flag limit
  <Action tone="minor">Long label</Action>, // flag limit
  <Action><Icon />Long label</Action>, // flag limit
  <Action className="mt-3" />,
  <section className="px-4">Long label</section>,
  <Shortcut>{"Too long"}</Shortcut>, // flag limit
  <Action className="m-2" style={{ width: 1 }}>
    {label}
  </Action>,
  <Action className="p-1" />, // flag restyle
  <Action className={`p-1 ${custom}`} />, // flag restyle
  <Action className={cn("m-2", active && "px-2")} />, // flag restyle
  <Action style={{ width: 5, color: "var(--primary)" }} />, // flag restyle
  <Other className="p-1" style={{ height: 2 }}>
    Long label
  </Other>,
];
