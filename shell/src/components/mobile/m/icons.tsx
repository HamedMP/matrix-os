import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import BrainData from "@hugeicons/core-free-icons/BrainIcon";
import CloudData from "@hugeicons/core-free-icons/CloudIcon";
import InboxData from "@hugeicons/core-free-icons/InboxIcon";
import LaptopData from "@hugeicons/core-free-icons/LaptopIcon";
import LayersData from "@hugeicons/core-free-icons/Layers01Icon";
import MessageData from "@hugeicons/core-free-icons/Message01Icon";
import MoreData from "@hugeicons/core-free-icons/MoreHorizontalIcon";
import RabbitData from "@hugeicons/core-free-icons/RabbitIcon";
import ServerData from "@hugeicons/core-free-icons/ServerStack01Icon";
import TerminalData from "@hugeicons/core-free-icons/ComputerTerminal01Icon";
import ArrowLeftData from "@hugeicons/core-free-icons/ArrowLeft01Icon";

/** The Web Mobile M/* icons, the same set the native app draws. */
export type MobileIcon = (props: { className?: string; "aria-hidden"?: boolean }) => React.ReactElement;

function icon(data: IconSvgElement): MobileIcon {
  return function MobileIconGlyph({ className, ...rest }) {
    return <HugeiconsIcon icon={data} size={24} strokeWidth={1.5} className={className} {...rest} />;
  };
}

export const StudioGlyph = icon(LayersData as IconSvgElement);
export const InboxGlyph = icon(InboxData as IconSvgElement);
export const RabbitGlyph = icon(RabbitData as IconSvgElement);
export const BrainGlyph = icon(BrainData as IconSvgElement);
export const MoreGlyph = icon(MoreData as IconSvgElement);
export const ChatGlyph = icon(MessageData as IconSvgElement);
export const TerminalGlyph = icon(TerminalData as IconSvgElement);
export const CloudGlyph = icon(CloudData as IconSvgElement);
export const LaptopGlyph = icon(LaptopData as IconSvgElement);
export const ServerGlyph = icon(ServerData as IconSvgElement);
export const BackGlyph = icon(ArrowLeftData as IconSvgElement);
