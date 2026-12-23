import { MoreMenu } from "@/components/ui/MoreMenu";

import { ACCOUNT_MENU_LABEL, accountMenuItems, type AccountMenuProps } from "./account-menu-actions";

/** The ··· account menu of the screens before sign-in is complete. */
export function AccountMenu(props: AccountMenuProps) {
  return <MoreMenu label={ACCOUNT_MENU_LABEL} items={accountMenuItems(props)} />;
}
