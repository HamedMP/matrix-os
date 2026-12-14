import { Button } from "@mos/ui/components/button";
import { Kbd } from "@mos/ui/components/kbd";
import { Select } from "@mos/ui/components/select";
import { SettingGroup, SettingRow, SettingSection } from "@mos/ui/components/setting-row";
import { TextField } from "@mos/ui/components/text-field";
import { RotateCcw, Search } from "lucide-react";
import { useState } from "react";

import { describeModifier, filterShortcuts, shortcutGroups, type ShortcutGroup } from "../keyboard/catalog";
import { macDesktop, resetBindings, setBinding, useBindings } from "../keyboard/keymap";
import { bindingGroups, defaultBindings, modifiers, type BindingGroup } from "../keyboard/modifiers";
import { NoticeLine } from "./notice";
import { PageLayout } from "./page-layout";
import { settingAnchor } from "./pages";
import type { Notice } from "./theme-actions";

const modifierOptions = modifiers.map((modifier) => ({ value: modifier, label: describeModifier(modifier) }));

const groupTitles: Record<BindingGroup, string> = {
  place: "Place tabs",
  session: "Session tabs",
  computer: "Computers",
};

const Keys = ({ keys }: { readonly keys: readonly string[] }) => (
  <span className="flex items-center gap-1">
    {keys.map((key) => (
      <Kbd key={key}>{key}</Kbd>
    ))}
  </span>
);

const GroupCard = ({ group, onSwap }: { readonly group: ShortcutGroup; readonly onSwap: (notice: Notice) => void }) => {
  const bindings = useBindings();
  const target = group.modifierGroup;
  return (
    <SettingSection
      id={settingAnchor("keyboard", group.id)}
      title={group.title}
      description={group.description}
      actions={
        target === null ? undefined : (
          <>
            <span aria-hidden="true" className="text-small text-muted-foreground">
              Modifier
            </span>
            <Select
              label={`${group.title} modifier`}
              hideLabel
              variant="chip"
              options={modifierOptions}
              value={bindings[target]}
              onValueChange={(modifier) => {
                const swapped = setBinding(target, modifier);
                if (swapped) {
                  onSwap({
                    tone: "info",
                    text: `${modifier} was used by ${groupTitles[swapped]}, so ${groupTitles[swapped]} now use ${bindings[target]}.`,
                  });
                }
              }}
            />
          </>
        )
      }
    >
      <SettingGroup>
        {group.shortcuts.map((shortcut) => (
          <SettingRow key={shortcut.id} title={shortcut.label} control={<Keys keys={shortcut.keys} />} />
        ))}
      </SettingGroup>
    </SettingSection>
  );
};

export const KeyboardPage = () => {
  const bindings = useBindings();
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const groups = filterShortcuts(shortcutGroups(bindings, macDesktop), query);
  const customized = bindingGroups.some((group) => bindings[group] !== defaultBindings[group]);
  const column = (ids: readonly string[]) =>
    groups
      .filter((group) => ids.includes(group.id))
      .map((group) => <GroupCard key={group.id} group={group} onSwap={setNotice} />);

  return (
    <PageLayout
      title="Keyboard shortcuts"
      description={`Hold ${bindings.place} for top tabs, ${bindings.session} for left tabs or ${bindings.computer} for computers. Press ? anywhere for this list.`}
      actions={
        <span id={settingAnchor("keyboard", "reset")} className="flex">
          <Button
            variant="secondary"
            size="md"
            disabled={!customized}
            onClick={() => {
              resetBindings();
              setNotice({ tone: "info", text: "Shortcuts are back to their defaults." });
            }}
          >
            <RotateCcw />
            Reset to defaults
          </Button>
        </span>
      }
    >
      <div className="flex flex-col gap-3">
        <TextField
          label="Search shortcuts"
          hideLabel
          icon={<Search />}
          placeholder="Search shortcuts"
          value={query}
          maxLength={60}
          onValueChange={setQuery}
        />
        {notice ? <NoticeLine notice={notice} onDismiss={() => setNotice(null)} /> : null}
      </div>
      {groups.length === 0 ? (
        <p className="py-6 text-center text-muted-foreground">No shortcuts match “{query.trim()}”.</p>
      ) : (
        <div className="grid items-start gap-6 @3xl:grid-cols-2">
          <div className="flex flex-col gap-6">{column(["place", "session", "computer", "quick"])}</div>
          <div className="flex flex-col gap-6">{column(["navigation", "terminals", "window"])}</div>
        </div>
      )}
      <p className="text-small text-muted-foreground">
        If a new modifier is already used by another group, Matrix swaps the two and tells you. Typing in text fields is
        never taken.
      </p>
    </PageLayout>
  );
};
