import type { SFSymbol } from "sf-symbols-typescript";

/** One row of a native menu. */
export interface MenuItem {
  key: string;
  label: string;
  /** Drawn beside the label on iOS. */
  systemImage?: SFSymbol;
  /** Drawn in red, as an action that removes something. */
  destructive?: boolean;
  /** Shown, but cannot be chosen now. */
  disabled?: boolean;
  onSelect: () => void;
}

export interface MoreMenuProps {
  /** What screen readers call the button. */
  label: string;
  items: readonly MenuItem[];
  /** Says, inside the menu, why some of it cannot be chosen now. */
  note?: string;
}
