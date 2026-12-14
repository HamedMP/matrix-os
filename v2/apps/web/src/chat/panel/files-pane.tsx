import { FilesBrowser } from "../../files/browser";
import { homePath } from "../../files/paths";
import type { ChatFolder } from "../folder";
import { updatePanelTab, type PanelTab } from "./state";

type FilesPaneProps = { readonly chatId: string; readonly tab: PanelTab; readonly folder: ChatFolder };

export const FilesPane = ({ chatId, tab, folder }: FilesPaneProps) => (
  <div className="flex size-full min-h-0 flex-col">
    <FilesBrowser
      path={tab.path ?? folder.path ?? homePath}
      onNavigate={(path) => updatePanelTab(chatId, tab.id, { path })}
      showPlaces={false}
    />
  </div>
);
