/** What the Control Tower overview shows for the loaded data and selection; pure, shared by the component and tests. */
import { CONTROL_TOWER_TABS, isRunEnded, type ControlTowerSelection, type ControlTowerTab } from "./model.js";
import { setupChecklist } from "./team-model.js";
import type { ControlTowerData } from "./use-control-tower.js";

const OWNER_TABS: ReadonlySet<ControlTowerTab> = new Set(["factories", "roles"]);

export function overviewModel(data: ControlTowerData, selection: ControlTowerSelection) {
  const { status, employees, factories, runs } = data;
  const owner = status.role === "owner";
  const tabs = CONTROL_TOWER_TABS.filter((tab) => owner || !OWNER_TABS.has(tab.id));
  const tab: ControlTowerTab = tabs.some((candidate) => candidate.id === selection.tab) ? selection.tab : "runs";
  // With several factories the picker chooses one (or all, with no New task target); otherwise the only one is used.
  const factoryId = selection.factoryId ?? (factories.length > 1 ? null : factories[0]?.id ?? runs[0]?.factoryId ?? null);
  const factoryName = factories.find((file) => file.id === factoryId)?.name ?? factoryId;
  const activeEmployees = employees.filter((employee) => employee.status !== "retired");
  const checklist = owner ? setupChecklist({ status, factories, employees, runs }) : null;
  /** A new owner's first visit: no runs yet and no factory or no team. */
  const firstRun = owner && runs.length === 0 && (factories.length === 0 || activeEmployees.length === 0);
  const counts: Partial<Record<ControlTowerTab, number>> = { runs: runs.filter((run) => !isRunEnded(run)).length, employees: activeEmployees.length };
  return { owner, tabs, tab, factoryId, factoryName, activeEmployees, checklist, firstRun, counts };
}
