import { createContext, useContext, type ReactNode } from "react";
import { ArrowLeft, GraduationCap } from "lucide-react";
import { Button } from "../Button.js";
import { useStudioPageBack } from "../studio/shell/StudioPage.js";
import { SectionPage } from "../studio-section/SectionStates.js";
import type { AcademyPageProps } from "./parts.js";

const FrameTabs = createContext<ReactNode>(null);

export function AcademyFrameTabs({ tabs, children }: { tabs: ReactNode; children: ReactNode }) {
  return <FrameTabs.Provider value={tabs}>{children}</FrameTabs.Provider>;
}

/** The Academy page: icon, title, subtitle, the tab's own actions and aside, and the shared tabs (Figma 86.x header). */
export function AcademyFrame({ title = "Academy", subtitle = "From your AI usage", actions, aside, hideTabs = false, children }: AcademyPageProps) {
  const tabs = useContext(FrameTabs);
  const back = useStudioPageBack();
  const headerActions = back ? <>
    <Button tone="studio" variant="ghost" size="sm" onClick={back}><ArrowLeft aria-hidden />Back to app</Button>
    {actions}
  </> : actions;
  return (
    <div className="ph-no-capture h-full min-h-0">
      <SectionPage icon={GraduationCap} title={title} subtitle={subtitle} testId="academy" actions={headerActions} aside={aside} tabs={hideTabs ? undefined : tabs}>
        {children}
      </SectionPage>
    </div>
  );
}
