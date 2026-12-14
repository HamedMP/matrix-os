import { ColorScheme } from "./color-scheme";
import { InterfaceSection } from "./interface-section";
import { PageLayout } from "./page-layout";
import { TerminalSection } from "./terminal-section";
import { ThemeSection } from "./theme-section";

export const AppearancePage = () => (
  <PageLayout
    title="Appearance"
    description="How Matrix looks in every window on this computer. Changes apply right away."
  >
    <ColorScheme />
    <ThemeSection />
    <InterfaceSection />
    <TerminalSection />
  </PageLayout>
);
