import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Menu } from "../studio/shell/Menu.js";
import "./org-analytics-gallery.css";

const teams = [
  { name: "Engineering", hours: 820, previousHours: 694, tasks: 2320, started: 2600, merged: 150, factory: 139, spend: 2000, value: 41000, active: 92 },
  { name: "Operations", hours: 260, previousHours: 220, tasks: 830, started: 1000, merged: 20, factory: 18, spend: 720, value: 13000, active: 71 },
  { name: "Finance", hours: 110, previousHours: 93, tasks: 412, started: 510, merged: 11, factory: 10, spend: 320, value: 5500, active: 55 },
  { name: "Sales", hours: 50, previousHours: 44, tasks: 250, started: 300, merged: 5, factory: 4, spend: 164, value: 2500, active: 38 },
] as const;
const delegates = [
  { name: "Riley Hart", team: "Engineering", tasks: 412, spend: 310 },
  { name: "Morgan Bell", team: "Operations", tasks: 388, spend: 290 },
  { name: "Jordan Lee", team: "Finance", tasks: 301, spend: 205 },
] as const;
const numbers = new Intl.NumberFormat("en-US");
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const compactDollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact" });

/** Local development fixture for Figma 33.1 (3138:85252). */
export function OrgAnalyticsGallery() {
  const [team, setTeam] = useState("All teams");
  const allTeams = team === "All teams";
  const rows: ReadonlyArray<(typeof teams)[number]> = allTeams ? teams : teams.filter(row => row.name === team);
  const people = allTeams ? delegates : delegates.filter(person => person.team === team);
  const sum = (field: Exclude<keyof (typeof teams)[number], "name" | "active">) =>
    rows.reduce<number>((total, row) => total + row[field], 0);
  const change = Math.round((sum("hours") / sum("previousHours") - 1) * 100);
  const cards = [
    { title: "Hours saved", value: `${numbers.format(sum("hours"))} h`, detail: `+${change}% vs Nov`, accent: true },
    { title: "Tasks done by agents", value: numbers.format(sum("tasks")), detail: `of ${numbers.format(sum("started"))} started` },
    { title: "PRs merged", value: numbers.format(sum("merged")), detail: `${Math.round(sum("factory") / sum("merged") * 100)}% via Factory` },
    { title: "Cost per task", value: `$${(sum("spend") / sum("tasks")).toFixed(2)}`, detail: `AI spend ${dollars.format(sum("spend"))}` },
    { title: "Value vs spend", value: `${Math.round(sum("value") / sum("spend"))}×`, detail: `${compactDollars.format(sum("value"))} value`, accent: true },
  ];
  return <section className="org-analytics-gallery" aria-label="Organization analytics">
    <header className="org-analytics-gallery-header">
      <h1>Org analytics · Example Studio</h1><span>December</span>
      <Pill tone="info">Sample data · preview</Pill>
      <Menu label="Filter by team" align="end" trigger={<Button tone="studio" variant="outline">{team}<ChevronDown size={14} aria-hidden /></Button>}
        sections={[{ id: "teams", radio: true, items: ["All teams", ...teams.map(row => row.name)].map(name => ({
        id: name, label: name, checked: team === name, onSelect: () => setTeam(name),
      })) }]} />
    </header>
    <div className="org-analytics-gallery-content">
      <dl className="org-analytics-gallery-metrics" aria-label="Usage metrics">
        {cards.map(card => <div key={card.title}>
          <dt>{card.title}</dt><dd>{card.value}</dd><dd data-accent={card.accent || undefined}>{card.detail}</dd>
        </div>)}
      </dl>
      <section className="org-analytics-gallery-list" aria-label="Adoption by team">
        <h2>Adoption by team</h2>
        <ul>{rows.map(row => <li className="org-analytics-adoption-row" key={row.name}>
          <strong>{row.name}</strong>
          <progress aria-label={`${row.name} weekly active`} max={100} value={row.active} />
          <span>{row.active}% weekly active</span>
          <span>{numbers.format(row.hours)} h saved</span>
        </li>)}</ul>
      </section>
      <section className="org-analytics-gallery-list" aria-label="Top people by delegated tasks">
        <h2>Top people · tasks delegated</h2>
        {people.length > 0 ? <ul>{people.map(person => <li className="org-analytics-delegate-row" key={person.name}>
          <strong>{person.name}</strong><span>{numbers.format(person.tasks)} tasks</span><span>{dollars.format(person.spend)} AI</span>
        </li>)}</ul> : <p>No delegated tasks this month.</p>}
      </section>
    </div>
  </section>;
}
