import { createContext, useContext, type ReactNode } from "react";
import { GraduationCap } from "lucide-react";
import { SectionPage } from "../studio-section/SectionStates.js";
import type { AcademyPageProps } from "./parts.js";

const FrameTabs = createContext<ReactNode>(null);

export function AcademyFrameTabs({ tabs, children }: { tabs: ReactNode; children: ReactNode }) {
  return <FrameTabs.Provider value={tabs}>{children}</FrameTabs.Provider>;
}

/** The Academy page: icon, title, subtitle, the tab's own actions and aside, and the shared tabs (Figma 86.x header). */
export function AcademyFrame({ title = "Academy", subtitle = "From your AI usage", actions, aside, hideTabs = false, children }: AcademyPageProps) {
  const tabs = useContext(FrameTabs);
  return (
    <SectionPage icon={GraduationCap} title={title} subtitle={subtitle} testId="academy" actions={actions} aside={aside} tabs={hideTabs ? undefined : tabs}>
      {children}
    </SectionPage>
  );
}
