import computers from "../assets/apps/computers.png";
import files from "../assets/apps/files.png";
import launcher from "../assets/apps/launcher.png";
import notes from "../assets/apps/notes.png";
import projects from "../assets/apps/projects.png";
import settings from "../assets/apps/settings.png";

const appIcons = { computers, files, launcher, notes, projects, settings } as const;

type AppIconName = keyof typeof appIcons;

const AppIcon = ({ name }: { readonly name: AppIconName }) => (
  <img src={appIcons[name]} alt="" draggable={false} className="block size-full object-contain select-none" />
);

export { AppIcon, type AppIconName };
