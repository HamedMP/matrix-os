import type { ThemeDocument } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { Dialog } from "@mos/ui/components/dialog";
import { FileButton } from "@mos/ui/components/file-button";
import { SettingSection } from "@mos/ui/components/setting-row";
import { TextField } from "@mos/ui/components/text-field";
import { ThemeCards } from "@mos/ui/components/theme-card";
import { Download, Plus } from "lucide-react";
import { useState, useSyncExternalStore, type FormEvent } from "react";

import { themeStore } from "../appearance/apply";
import { resolve } from "../appearance/engine";
import { copyName } from "../appearance/naming";
import { presets } from "../appearance/presets";
import { NoticeLine } from "./notice";
import { settingAnchor } from "./pages";
import { createTheme, duplicateTheme, importThemeFile, type Notice } from "./theme-actions";

const swatch = (theme: ThemeDocument, mode: "light" | "dark") => {
  const palette = resolve(theme, mode);
  return { surface: palette.background, chrome: palette.accent, ink: palette.primary };
};

const CreateTheme = ({ onDone }: { readonly onDone: (notice: Notice) => void }) => {
  const [name, setName] = useState(() => copyName(themeStore.current().name));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onDone(createTheme(name));
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <p className="text-small text-muted-foreground">
        Starts as a copy of “{themeStore.current().name}”. Change its colors from a coding agent or by importing JSON.
      </p>
      <TextField label="Theme name" value={name} onValueChange={setName} autoFocus maxLength={40} />
      <div className="flex justify-end">
        <Button type="submit" variant="primary" size="md" disabled={!name.trim()}>
          Create theme
        </Button>
      </div>
    </form>
  );
};

export const ThemeSection = () => {
  const snapshot = useSyncExternalStore(themeStore.subscribe, themeStore.getSnapshot);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [creating, setCreating] = useState(false);
  const themes = [...presets, ...snapshot.userThemes].map((theme) => ({
    value: theme.id,
    name: theme.name,
    light: swatch(theme, "light"),
    dark: swatch(theme, "dark"),
  }));

  return (
    <SettingSection
      id={settingAnchor("appearance", "themes")}
      title="Themes"
      description="Each theme has a light and a dark palette. Duplicate one to make it yours."
      actions={
        <>
          <FileButton
            accept="application/json,.json"
            icon={<Download />}
            onFile={(file) => void importThemeFile(file).then(setNotice)}
          >
            Import theme
          </FileButton>
          <Button variant="secondary" size="md" onClick={() => setCreating(true)}>
            <Plus />
            Create theme
          </Button>
        </>
      }
    >
      <ThemeCards
        label="Theme"
        themes={themes}
        value={snapshot.selectedId}
        onValueChange={(id) => {
          themeStore.select(id);
          setNotice(null);
        }}
        onDuplicate={(id) => setNotice(duplicateTheme(id))}
      />
      {notice ? <NoticeLine notice={notice} onDismiss={() => setNotice(null)} /> : null}
      <Dialog open={creating} onOpenChange={setCreating} title="Create theme">
        <CreateTheme
          onDone={(next) => {
            setNotice(next);
            if (next.tone === "info") setCreating(false);
          }}
        />
      </Dialog>
    </SettingSection>
  );
};
