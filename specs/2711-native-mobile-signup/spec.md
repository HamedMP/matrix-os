# Native Mobile email signup

[ENG-364](https://linear.app/matrix-os/issue/ENG-364/implement-the-approved-native-mobile-signup-and-first-run-flow) · [First Run signup design](https://www.figma.com/design/DaaEbN79NQHN4HXa5Upgg5/Mobile-app?node-id=3106-684)

## Journey

- The signed-out Matrix Cloud entry offers **Create an account**. Ask for the email address, then a six-digit verification code. Link the Terms of Service and Privacy Policy at confirmation. Use Clerk's existing username allocation logic after verification.
- When the email belongs to an existing account, use its existing email-code sign-in and label confirmation accordingly. Keep the existing provider and self-hosted paths available.
- Let the user correct an invalid or expired code, resend after a 30-second cooldown, or change the address. Disable overlapping requests. If session activation fails after verification, let the user retry session activation without consuming another code.
- Send the verified session to the existing hosted journey. The Platform decides whether to offer a free computer. Eligible users can tap **Set up** in the app and see progress, capacity errors, and recovery through the existing journey. Accounts with a computer continue to it.

## Checks and boundaries

- Test new and existing accounts, incorrect-code recovery, resend cooldown, and handoff through the native auth entry. Validate the changed journey on an iOS simulator as requested in this slice. Keep ENG-364's broader device qualification outstanding.
- Clerk verifies the email and owns identity and session issuance. The app supplies legal acceptance only after the user acts on the verification screen and does not display raw Clerk errors. Keep attempts in memory. The hosted Platform retains Clerk bearer authentication, entitlement, and provisioning controls through the existing `/api/journey` and `/api/journey/retry-provision` endpoints. No new endpoints or persistence.
- Product and design review of the revised first run is recommended. The requester authorized this implementation with the linked design.
- Update the public mobile signup guide in the separate `FinnaAI/matrix-os-site` repository as a documentation follow-up.
