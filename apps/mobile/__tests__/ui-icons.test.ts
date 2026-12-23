import Add01Icon from "@hugeicons/core-free-icons/Add01Icon";
import AlertCircleIcon from "@hugeicons/core-free-icons/AlertCircleIcon";
import AppleIcon from "@hugeicons/core-free-icons/AppleIcon";
import Archive02Icon from "@hugeicons/core-free-icons/Archive02Icon";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowMoveDownRightIcon from "@hugeicons/core-free-icons/ArrowMoveDownRightIcon";
import ArrowUp01Icon from "@hugeicons/core-free-icons/ArrowUp01Icon";
import ArrowLeft01Icon from "@hugeicons/core-free-icons/ArrowLeft01Icon";
import ArrowLeft02Icon from "@hugeicons/core-free-icons/ArrowLeft02Icon";
import ArrowReloadHorizontalIcon from "@hugeicons/core-free-icons/ArrowReloadHorizontalIcon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import ArrowUp02Icon from "@hugeicons/core-free-icons/ArrowUp02Icon";
import BlocksIcon from "@hugeicons/core-free-icons/BlocksIcon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import Clock01Icon from "@hugeicons/core-free-icons/Clock01Icon";
import CloudOffIcon from "@hugeicons/core-free-icons/CloudOffIcon";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import CommandLineIcon from "@hugeicons/core-free-icons/CommandLineIcon";
import ComputerIcon from "@hugeicons/core-free-icons/ComputerIcon";
import ComputerTerminal01Icon from "@hugeicons/core-free-icons/ComputerTerminal01Icon";
import CubeIcon from "@hugeicons/core-free-icons/CubeIcon";
import Delete02Icon from "@hugeicons/core-free-icons/Delete02Icon";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import GithubIcon from "@hugeicons/core-free-icons/GithubIcon";
import GlobeIcon from "@hugeicons/core-free-icons/GlobeIcon";
import GoogleIcon from "@hugeicons/core-free-icons/GoogleIcon";
import GridViewIcon from "@hugeicons/core-free-icons/GridViewIcon";
import CreditCardIcon from "@hugeicons/core-free-icons/CreditCardIcon";
import ArrowDataTransferHorizontalIcon from "@hugeicons/core-free-icons/ArrowDataTransferHorizontalIcon";
import CheckmarkCircle02Icon from "@hugeicons/core-free-icons/CheckmarkCircle02Icon";
import ArrowUpRight01Icon from "@hugeicons/core-free-icons/ArrowUpRight01Icon";
import HourglassIcon from "@hugeicons/core-free-icons/HourglassIcon";
import Image01Icon from "@hugeicons/core-free-icons/Image01Icon";
import InformationCircleIcon from "@hugeicons/core-free-icons/InformationCircleIcon";
import Loading03Icon from "@hugeicons/core-free-icons/Loading03Icon";
import Mail01Icon from "@hugeicons/core-free-icons/Mail01Icon";
import Message01Icon from "@hugeicons/core-free-icons/Message01Icon";
import Mic01Icon from "@hugeicons/core-free-icons/Mic01Icon";
import MoreHorizontalIcon from "@hugeicons/core-free-icons/MoreHorizontalIcon";
import PauseCircleIcon from "@hugeicons/core-free-icons/PauseCircleIcon";
import PencilEdit02Icon from "@hugeicons/core-free-icons/PencilEdit02Icon";
import RotateLeft01Icon from "@hugeicons/core-free-icons/RotateLeft01Icon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import Settings02Icon from "@hugeicons/core-free-icons/Settings02Icon";
import Share08Icon from "@hugeicons/core-free-icons/Share08Icon";
import SidebarLeftIcon from "@hugeicons/core-free-icons/SidebarLeftIcon";
import SparklesIcon from "@hugeicons/core-free-icons/SparklesIcon";
import SquareLock02Icon from "@hugeicons/core-free-icons/SquareLock02Icon";
import StopIcon from "@hugeicons/core-free-icons/StopIcon";
import Ticket01Icon from "@hugeicons/core-free-icons/Ticket01Icon";
import Tick02Icon from "@hugeicons/core-free-icons/Tick02Icon";
import UserMultiple02Icon from "@hugeicons/core-free-icons/UserMultiple02Icon";
import WifiOff01Icon from "@hugeicons/core-free-icons/WifiOff01Icon";

import * as icons from "../components/ui/icons";

describe("role icons", () => {
  it("maps every role to its Hugeicon", () => {
    expect(icons).toMatchObject({
      ChatsTabIcon: Message01Icon,
      AgentsTabIcon: SparklesIcon,
      AppsTabIcon: GridViewIcon,
      TerminalTabIcon: ComputerTerminal01Icon,
      SettingsTabIcon: Settings02Icon,
      SidePanelIcon: SidebarLeftIcon,
      NewChatIcon: PencilEdit02Icon,
      BackIcon: ArrowLeft01Icon,
      InfoIcon: InformationCircleIcon,
      MoreIcon: MoreHorizontalIcon,
      CloseIcon: Cancel01Icon,
      AlertIcon: AlertCircleIcon,
      AddIcon: Add01Icon,
      PhotoIcon: Image01Icon,
      SkillIcon: CubeIcon,
      CommandIcon: CommandLineIcon,
      MicIcon: Mic01Icon,
      SendIcon: ArrowUp02Icon,
      StopIcon,
      DisclosureDownIcon: ArrowDown01Icon,
      ChevronRightIcon: ArrowRight01Icon,
      SearchIcon: Search01Icon,
      CheckIcon: Tick02Icon,
      LoadingIcon: Loading03Icon,
      RetryIcon: ArrowReloadHorizontalIcon,
      OfflineIcon: CloudOffIcon,
      ChatIcon: Message01Icon,
      FolderIcon: Folder01Icon,
      ConnectAppsIcon: BlocksIcon,
      SharedIcon: UserMultiple02Icon,
      DocumentIcon: File01Icon,
      LockIcon: SquareLock02Icon,
      EditIcon: PencilEdit02Icon,
      ShareIcon: Share08Icon,
      CopyIcon: Copy01Icon,
      ArchiveIcon: Archive02Icon,
      MoveUpIcon: ArrowUp01Icon,
      MoveDownIcon: ArrowDown01Icon,
      SteerIcon: ArrowMoveDownRightIcon,
      DeleteIcon: Delete02Icon,
      AndroidBackIcon: ArrowLeft02Icon,
      AppleLogoIcon: AppleIcon,
      GoogleLogoIcon: GoogleIcon,
      GithubLogoIcon: GithubIcon,
      MailIcon: Mail01Icon,
      ComputerIcon,
      ClockIcon: Clock01Icon,
      TicketIcon: Ticket01Icon,
      GlobeIcon,
      PauseIcon: PauseCircleIcon,
      WifiOffIcon: WifiOff01Icon,
      HourglassIcon,
      RestorePurchasesIcon: RotateLeft01Icon,
      CreditCardIcon,
      ChangePlanIcon: ArrowDataTransferHorizontalIcon,
      CreditIcon: SparklesIcon,
      SuccessIcon: CheckmarkCircle02Icon,
      ExternalLinkIcon: ArrowUpRight01Icon,
    });
  });

  it("exports nothing but the 58 roles", () => {
    expect(Object.keys(icons)).toHaveLength(58);
    for (const icon of Object.values(icons)) {
      expect(Array.isArray(icon)).toBe(true);
    }
  });
});
