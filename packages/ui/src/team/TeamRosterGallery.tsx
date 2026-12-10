import { useState } from "react";
import { Button } from "../Button.js";
import { TeamEmployeeProfileGallery } from "./TeamEmployeeProfileGallery.js";
import { TeamPage } from "./TeamPage.js";
import { TeamTicketBoardPreview } from "./assignment/TeamTicketBoardPreview.js";
import { galleryPeople } from "./gallery-people.js";
import type { TeamRosterDetails } from "./TeamRoster.js";
import type { TeamPageView } from "./team-roster-model.js";

const view: Extract<TeamPageView, { kind: "roster" }> = {
  kind: "roster", organizationName: "Acme Studio", subtitle: "Acme Studio · 3 people",
  people: [
    { actorId: "user_yuhan", displayName: "Yuhan", role: "org:admin" },
    { actorId: "user_nima", displayName: "Nima", role: "org:member" },
    { actorId: "user_amin", displayName: "Amin", role: "org:member" },
  ],
  aiEmployees: null, canInvite: true, hasMore: false, stale: null,
};

const employees: NonNullable<TeamRosterDetails["employees"]> = [
  { id: "nova", name: "Nova", title: "Support engineer", status: "working",
    computer: { name: "Nova’s computer", kind: "owned", connection: "connected" },
    services: ["Gmail", "Slack", "Linear"], activity: "Triaging 6 new issues · ENG" },
  { id: "rex", name: "Rex", title: "QA engineer", status: "needs-you",
    computer: { name: "Rex’s computer", kind: "owned", connection: "connected" },
    services: ["GitHub", "Slack"], activity: "Wants approval to run the soak test" },
  { id: "mila", name: "Mila", title: "Ops analyst", status: "idle",
    computer: { name: "Mila’s computer", kind: "owned", connection: "connected" },
    services: ["Google Drive", "Slack", "Stripe"], activity: "Weekly spend report sent Monday" },
];

/** Isolated fixture for the flagged Studio comparison gallery (15.1, 3081:30306). */
export function TeamRosterGallery({ bundledIconForPath }: { bundledIconForPath?: (path: string) => string | undefined }) {
  const [destination, setDestination] = useState("");
  const [profileOpen, setProfileOpen] = useState(false);
  if (destination) {
    return <section className="team-gallery-destination">
      <h2>{destination}</h2><Button tone="studio" variant="outline" onClick={() => setDestination("")}>Back to Team</Button>
    </section>;
  }
  if (profileOpen) return <TeamEmployeeProfileGallery onBack={() => setProfileOpen(false)} bundledIconForPath={bundledIconForPath} />;
  const previewEmployees = employees.map(employee =>
    employee.id === "nova" ? { ...employee, onOpenProfile: () => setProfileOpen(true) } : employee,
  );
  return <section id="team-roster" className="team-gallery-frame" aria-label="Team roster preview">
    <TeamPage studio view={view} onRetry={() => setDestination("")} onInvite={() => setDestination("Invite person")}
      onMessage={member => setDestination(`Message ${member.displayName}`)}
      details={{ people: galleryPeople, employees: previewEmployees, onBack: () => setDestination("App"), onHire: () => setDestination("Hire rabbit"),
        onTeleport: id => {
          const employee = employees.find(row => row.id === id);
          if (employee) setDestination(employee.computer.name);
        },
        tickets: { sources: ["Linear", "GitHub", "GitLab", "Jira"], open: 23, onRabbits: 9,
          content: <TeamTicketBoardPreview /> },
      }} />
  </section>;
}
