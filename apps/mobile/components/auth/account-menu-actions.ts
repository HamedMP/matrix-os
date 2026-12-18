export interface AccountMenuProps {
  onContactSupport: () => void;
  onSignOut: () => void;
  /** Leave out where deleting cannot work, such as without a connection. */
  onDeleteAccount?: () => void;
}

export interface AccountMenuItem {
  key: "contact-support" | "sign-out" | "delete-account";
  label: string;
  destructive: boolean;
  onSelect: () => void;
}

/** The account menu's items, in order. Both platforms draw this one list. */
export function accountMenuItems({ onContactSupport, onSignOut, onDeleteAccount }: AccountMenuProps): AccountMenuItem[] {
  const items: AccountMenuItem[] = [
    { key: "contact-support", label: "Contact support", destructive: false, onSelect: onContactSupport },
    { key: "sign-out", label: "Sign out", destructive: false, onSelect: onSignOut },
  ];
  if (onDeleteAccount) {
    items.push({ key: "delete-account", label: "Delete account", destructive: true, onSelect: onDeleteAccount });
  }
  return items;
}

export const ACCOUNT_MENU_LABEL = "Account options";
