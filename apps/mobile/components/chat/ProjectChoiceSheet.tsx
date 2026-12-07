import type { CanonicalChatModelSelection } from "@matrix-os/contracts";
import { useState } from "react";
import { FlatList, Text, View, type ListRenderItemInfo } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { Button, FolderIcon, IconTile, ItemRow, ItemRowSkeletons, Sheet, SheetGrabber } from "@/components/ui";
import { useCanonicalChatSession } from "@/lib/canonical-chat-session-context";
import { useProjects } from "@/lib/queries/use-projects";
import type { ProjectSummary } from "@/lib/requests/projects";

export interface ProjectChoiceSheetProps {
  visible: boolean;
  onClose: () => void;
  /** A Project was tapped: the message being written goes to it. */
  onChoose: (project: ProjectSummary) => void;
}

/**
 * Puts the message being written in a Project, for a model that runs only
 * inside one, keeping its text and attachments: a new chat is created in the
 * Project when it is sent, and an open chat outside one hands its message to
 * a new chat there, with the model that needs the Project.
 */
export function useDraftProjectChoice({ activeChatId, selection, carryDraftToNewChat }: {
  activeChatId: string | null;
  selection: CanonicalChatModelSelection | null;
  carryDraftToNewChat: () => void;
}) {
  const { startDraftChat, selectedProjectId, setSelectedProjectId, setSelectionOverride } = useCanonicalChatSession();
  const [visible, setVisible] = useState(false);
  const [chosen, setChosen] = useState<ProjectSummary | null>(null);
  const onChoose = (project: ProjectSummary) => {
    setVisible(false);
    setChosen(project);
    if (activeChatId === null) {
      setSelectedProjectId(project.id);
      return;
    }
    carryDraftToNewChat();
    startDraftChat(project.id);
    if (selection) setSelectionOverride(selection);
  };
  const newChatProject = activeChatId === null && chosen?.id === selectedProjectId ? chosen : null;
  return {
    open: () => setVisible(true),
    /** The new chat's title once a Project was chosen for it here. */
    newChatTitle: newChatProject ? `New chat in ${newChatProject.name}` : null,
    sheet: { visible, onClose: () => setVisible(false), onChoose } satisfies ProjectChoiceSheetProps,
  };
}

/** The projects to put the message being written in. They are read once the sheet is first opened. */
export function ProjectChoiceSheet({ visible, onClose, onChoose }: ProjectChoiceSheetProps) {
  // Drawn from the first opening on, so the list stays while the sheet slides away.
  const [opened, setOpened] = useState(visible);
  if (visible && !opened) setOpened(true);
  return (
    <Sheet visible={visible} onClose={onClose} testID="project-choice-sheet">
      {opened ? <ProjectChoices onChoose={onChoose} /> : null}
    </Sheet>
  );
}

function ProjectChoices({ onChoose }: Pick<ProjectChoiceSheetProps, "onChoose">) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const projects = useProjects();
  const failed = projects.isError && projects.projects.length === 0;
  const renderProject = ({ item }: ListRenderItemInfo<ProjectSummary>) => <ProjectChoiceRow project={item} onChoose={onChoose} />;

  return (
    <View style={[styles.sheet, { paddingBottom: insets.bottom + theme.v2.space[10] }]}>
      <SheetGrabber />
      <Text accessibilityRole="header" style={styles.title}>Choose a Project</Text>
      {projects.isPending ? (
        <ItemRowSkeletons leadingSize={40} leadingShape="tile" density="comfortable" gap={14} />
      ) : failed ? (
        <View style={styles.notice}>
          <Text accessibilityRole="alert" style={styles.noticeText}>Projects could not be loaded.</Text>
          <Button variant="text" label="Try again" onPress={() => void projects.refetch()} />
        </View>
      ) : (
        <FlatList
          style={styles.list}
          data={projects.projects}
          keyExtractor={(project) => project.id}
          keyboardShouldPersistTaps="handled"
          renderItem={renderProject}
          ListEmptyComponent={(
            <Text style={styles.noticeText}>No projects yet. Create one from Projects in the side panel.</Text>
          )}
        />
      )}
    </View>
  );
}

function ProjectChoiceRow({ project, onChoose }: { project: ProjectSummary } & Pick<ProjectChoiceSheetProps, "onChoose">) {
  return (
    <ItemRow
      accessibilityLabel={project.name}
      density="comfortable"
      gap={14}
      leading={<IconTile icon={FolderIcon} size={40} />}
      title={project.name}
      onPress={() => onChoose(project)}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  sheet: {
    gap: theme.v2.space[12],
    paddingHorizontal: theme.v2.space[20],
  },
  title: {
    ...theme.v2.text.headline,
    color: theme.v2.colors.textDefault,
  },
  list: {
    maxHeight: 420,
  },
  notice: {
    alignItems: "center",
    gap: theme.v2.space[4],
  },
  noticeText: {
    ...theme.v2.text.label,
    color: theme.v2.colors.textSubtle,
    textAlign: "center",
  },
}));
