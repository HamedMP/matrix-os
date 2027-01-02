# Matrix-owned Google Contacts connections

People who connect Google Contacts in Settings can select that account from Chat, Matrix Core, and installed apps. Preserve the existing `google_contacts` actions for listing contacts, reading a contact, listing contact groups, and creating one contact after approval.

## Consent and cutover

- Enable the People API in a dedicated Google OAuth project and register the existing Workspace callback. Google revokes grants across the project's OAuth clients. The Contacts project must be separate from other Matrix Google integrations. The `contacts` scope supports the existing read and create actions. Confirm the scope's Google verification requirements with the registered project before public rollout. [People API scopes](https://developers.google.com/identity/protocols/oauth2/scopes#people)
- Install `GOOGLE_CONTACTS_OAUTH_CLIENT_ID` and `GOOGLE_CONTACTS_OAUTH_CLIENT_SECRET` with `GOOGLE_WORKSPACE_OAUTH_CALLBACK_URL` and `GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY`. Add the shared Workspace Cloud Run bindings before live qualification. The per-owner `google-contacts-matrix-oauth` flag enables Matrix consent. The `google-contacts-pipedream-retired` flag stops legacy connect, sync, discovery, import, and action transport after owner reconnection. Both flags default off.
- A verified Google subject keeps its Matrix connection ID after successful reauthorization. A legacy row has no independently verified subject, so migration requires selecting and explicitly rebinding to the Matrix connection. Owners can remove either grant by exact ID. An unsuccessful provider revocation keeps its cleanup retryable.

## Security and runtime wiring

| Entry point | Authority and validation |
| --- | --- |
| Connect, authorize, inventory, refresh, disconnect | Verified selected Matrix owner, service and account binding, exact first-party launcher and return URL. |
| Workspace callback | Expiring one-use state, PKCE, browser cookie proof, verified Google subject and email, required scope, and final owner admission. |
| Read and write actions | Selected owner and account, exact catalog schema, existing visibility and approval checks, and grant revision and eligibility checks before dispatch. Installed apps use the declared read grant. |
| Legacy import and cleanup | Authenticated existing webhook. Imports and calls stop when retired. Explicit legacy disconnect remains available. |

Platform startup registers the Contacts adapter in the shared Workspace runtime. Credentials remain encrypted in owner-scoped Postgres storage. The existing migration lock widens the service check and preserves grants installed by sibling Workspace releases. The adapter sends fixed People API requests with the existing parameter mappings. List actions return provider paging and sync tokens. The provider may require a new initial page after a sync token expires. [People API contacts](https://developers.google.com/people/v1/contacts)

Responses use the existing byte and chunk limits. Each provider call has a ten-second deadline. Redirects fail closed. Cancellation can stop dispatch. Once admitted, a create request keeps its provider deadline and Matrix never automatically repeats an ambiguous write. Run multiple approved creates sequentially for the same provider account. [People API createContact](https://developers.google.com/people/api/rest/v1/people/createContact)

## Acceptance

| Starting state | Action and result | Fixture or rollout evidence |
| --- | --- | --- |
| Owner with an existing legacy row | Consent using the Contacts project, select the exact Matrix ID, then reconnect and observe the same ID. Other owners cannot use the grant. | Workspace OAuth route, persisted grants, client launcher and inventory parsing with fake provider. |
| Active Matrix connection | List contacts and groups, read one contact, create one approved contact. Exact requests preserve cursor parameters, names, email, and phone. | Gateway, external Matrix Core owner approval, and People API fixtures. Tampering, replay, and read-only writes fail before dispatch. |
| Installed app with a Contacts read grant | Read using the owner binding. A write is refused. | Real installed-app capability route and test capability file. |
| Owner retired from legacy | Explicit legacy selection fails and sync refuses late legacy rows. Owner can still revoke both grants. | Gateway and persisted rows with fake provider. |

Ask integration maintainers and representative Contacts owners to review consent and reconnect before rollout. Qualify against an approved test identity with disposable contacts. Capture live Web Canvas, Web Desktop, Electron Desktop, Web Mobile, and Native Mobile connect and reconnect evidence before review. Update the Connect Apps guide in a separate `FinnaAI/matrix-os-site` documentation PR after qualification.
