import { AccountPage } from "../../settings/account/AccountPage.js";

/** Fixture only: nothing is pending, and Sign out here signs nobody out. */
const loadReadiness = async () => ({ items: [], checked: ["home_mirror"], observedAt: new Date().toISOString() });

/** Figma 3g.15 Account and L13.1 Sign out (3187:145629), without a Clerk session. */
export function AccountGallery() {
  return (
    <section aria-label="L13 Account" style={{ maxWidth: 720 }}>
      <AccountPage
        identity={{ name: "Ava Example", email: "ava@example.com", signInMethod: "Google" }}
        deviceLabel="This computer"
        onManageAccount={() => undefined}
        loadReadiness={loadReadiness}
        onSignOut={async () => undefined}
        onDeleteAccount={() => undefined}
      />
    </section>
  );
}
