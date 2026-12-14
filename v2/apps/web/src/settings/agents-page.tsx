import type { ThemeDocument } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { SettingGroup, SettingRow, SettingSection } from "@mos/ui/components/setting-row";
import { Switch } from "@mos/ui/components/switch";
import { Tag } from "@mos/ui/components/tag";
import { FileText, Palette, Trash2 } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { themeStore } from "../appearance/apply";
import { matrix } from "../appearance/presets";
import { CopyButton } from "./copy-button";
import { NoticeLine } from "./notice";
import { PageLayout } from "./page-layout";
import { settingAnchor } from "./pages";
import { openSettingsPage } from "./state";
import { removeTheme, type Notice } from "./theme-actions";

const guidePath = "~/matrix-os/AGENTS.md";

const commands = [
  { command: "matrix theme", description: "List, apply, create or import themes." },
  { command: "matrix keys", description: "Read, change or reset keyboard shortcuts." },
  { command: "matrix layout", description: "Open, close and arrange places." },
  { command: "matrix rail", description: "Pin, hide and reorder rail items." },
  { command: "matrix settings", description: "Read or change any setting by its key." },
  { command: "matrix mod", description: "Add, enable or disable mods." },
] as const;

type Removed = { readonly notice: Notice; readonly undo: () => void };

const InstalledTheme = ({
  theme,
  onRemoved,
}: {
  readonly theme: ThemeDocument;
  readonly onRemoved: (removed: Removed) => void;
}) => {
  const selectedId = useSyncExternalStore(themeStore.subscribe, () => themeStore.getSnapshot().selectedId);
  return (
    <SettingRow
      icon={<Palette />}
      title={
        <>
          {theme.name}
          <Tag>Theme</Tag>
        </>
      }
      description={selectedId === theme.id ? "In use on this computer" : "Custom theme with a light and a dark palette"}
      control={
        <>
          <Switch
            label={`Use ${theme.name}`}
            checked={selectedId === theme.id}
            onCheckedChange={(on) => themeStore.select(on ? theme.id : matrix.id)}
          />
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Remove ${theme.name}`}
            onClick={() => {
              const undo = removeTheme(theme.id);
              if (undo) onRemoved({ notice: { tone: "info", text: `Removed “${theme.name}”.` }, undo });
            }}
          >
            <Trash2 className="text-muted-foreground" />
          </Button>
        </>
      }
    />
  );
};

const Installed = () => {
  const userThemes = useSyncExternalStore(themeStore.subscribe, () => themeStore.getSnapshot().userThemes);
  const [removed, setRemoved] = useState<Removed | null>(null);
  return (
    <SettingSection
      id={settingAnchor("agents", "installed")}
      title="Installed customizations"
      description="Themes made by you or your agents. Turn one off to go back to Matrix."
    >
      {removed ? (
        <NoticeLine
          notice={removed.notice}
          onDismiss={() => setRemoved(null)}
          action={
            <Button
              variant="secondary"
              onClick={() => {
                removed.undo();
                setRemoved(null);
              }}
            >
              Undo
            </Button>
          }
        />
      ) : null}
      {userThemes.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-6 py-8 text-center">
          <Palette className="size-5 text-brand" aria-hidden="true" />
          <div className="flex flex-col gap-1">
            <p className="text-body font-medium">No custom themes yet</p>
            <p className="text-small text-muted-foreground">
              Duplicate or import a theme in Appearance, or ask an agent to make one.
            </p>
          </div>
          <Button variant="secondary" size="md" onClick={() => openSettingsPage("appearance", "themes")}>
            Open Appearance
          </Button>
        </div>
      ) : (
        <SettingGroup label="Installed customizations">
          {userThemes.map((theme) => (
            <InstalledTheme key={theme.id} theme={theme} onRemoved={setRemoved} />
          ))}
        </SettingGroup>
      )}
    </SettingSection>
  );
};

export const AgentsPage = () => (
  <PageLayout
    title="Agents & customization"
    description="Everything in Matrix can be changed by asking a coding agent on this computer. It reads one guide and uses the matrix command."
  >
    <SettingSection
      id={settingAnchor("agents", "guide")}
      title="Agent guide"
      description="Agents read this file to learn what they can change and how to undo it. Add your own rules to it."
    >
      <SettingGroup>
        <SettingRow
          icon={<FileText />}
          title={<span className="font-mono text-mono">{guidePath}</span>}
          description="Matrix agent guide. CLAUDE.md in the same folder points to it."
          control={<CopyButton text={guidePath} label="Copy path" />}
        />
      </SettingGroup>
    </SettingSection>
    <SettingSection
      id={settingAnchor("agents", "cli")}
      title="Command line"
      description="The same changes from a terminal. Agents use these too."
    >
      <SettingGroup label="Matrix commands">
        {commands.map((entry) => (
          <SettingRow
            key={entry.command}
            title={
              <span className="flex min-w-0 items-center gap-6">
                <span className="w-32 shrink-0 font-mono text-mono">{entry.command}</span>
                <span className="truncate font-normal text-muted-foreground">{entry.description}</span>
              </span>
            }
            control={<CopyButton text={entry.command} />}
          />
        ))}
      </SettingGroup>
    </SettingSection>
    <Installed />
  </PageLayout>
);
