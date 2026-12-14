export interface AccountMenuProps {
  onContactSupport: () => void;
  onSignOut: () => void;
  onDeleteAccount: () => void;
}

export interface AccountMenuItem {
  key: "contact-support" | "sign-out" | "delete-account";
  label: string;
  destructive: boolean;
  onSelect: () => void;
}

/** The account menu's items, in order. Both platforms draw this one list. */
export function accountMenuItems({ onContactSupport, onSignOut, onDeleteAccount }: AccountMenuProps): AccountMenuItem[] {
  return [
    { key: "contact-support", label: "Contact support", destructive: false, onSelect: onContactSupport },
    { key: "sign-out", label: "Sign out", destructive: false, onSelect: onSignOut },
    { key: "delete-account", label: "Delete account", destructive: true, onSelect: onDeleteAccount },
  ];
}

export const ACCOUNT_MENU_LABEL = "Account options";
