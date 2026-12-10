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
import SearchData from "@hugeicons/core-free-icons/Search01Icon";
import AddData from "@hugeicons/core-free-icons/Add01Icon";
import CancelData from "@hugeicons/core-free-icons/Cancel01Icon";
import ChevronRightData from "@hugeicons/core-free-icons/ArrowRight01Icon";
import DownloadData from "@hugeicons/core-free-icons/Download04Icon";
import LogoutData from "@hugeicons/core-free-icons/Logout01Icon";
import DeleteData from "@hugeicons/core-free-icons/Delete02Icon";
import ComputerData from "@hugeicons/core-free-icons/ComputerIcon";
import RoboticData from "@hugeicons/core-free-icons/RoboticIcon";
import NotificationData from "@hugeicons/core-free-icons/Notification01Icon";
import PaintBoardData from "@hugeicons/core-free-icons/PaintBoardIcon";
import UserData from "@hugeicons/core-free-icons/UserIcon";
import CreditCardData from "@hugeicons/core-free-icons/CreditCardIcon";
import KeyData from "@hugeicons/core-free-icons/Key01Icon";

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
export const SearchGlyph = icon(SearchData as IconSvgElement);
export const AddGlyph = icon(AddData as IconSvgElement);
export const CloseGlyph = icon(CancelData as IconSvgElement);
export const ChevronGlyph = icon(ChevronRightData as IconSvgElement);
export const DownloadGlyph = icon(DownloadData as IconSvgElement);
export const SignOutGlyph = icon(LogoutData as IconSvgElement);
export const DeleteGlyph = icon(DeleteData as IconSvgElement);
// M12.2 Settings row icons, the same set Native draws.
export const ComputerGlyph = icon(ComputerData as IconSvgElement);
export const RoboticGlyph = icon(RoboticData as IconSvgElement);
export const NotificationGlyph = icon(NotificationData as IconSvgElement);
export const PaintBoardGlyph = icon(PaintBoardData as IconSvgElement);
export const UserGlyph = icon(UserData as IconSvgElement);
export const CreditCardGlyph = icon(CreditCardData as IconSvgElement);
export const KeyGlyph = icon(KeyData as IconSvgElement);

/** M2.1's bare `>_` session glyph: the prompt without the window frame. */
const BARE_TERMINAL = [
  ["path", { d: "M4 7L9 12L4 17", stroke: "currentColor", strokeLinecap: "round", strokeLinejoin: "round", strokeWidth: "1.5", key: "0" }],
  ["path", { d: "M11.5 18H20", stroke: "currentColor", strokeLinecap: "round", strokeLinejoin: "round", strokeWidth: "1.5", key: "1" }],
] as unknown as IconSvgElement;
export const BareTerminalGlyph = icon(BARE_TERMINAL);
