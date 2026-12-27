# Matrix-owned Discord Connect Apps

[ENG-104](https://linear.app/matrix-os/issue/ENG-104/fix-discord-channel-discovery-for-regular-oauth-connections) covers the related Discord authority defect. [Draft #2364](https://github.com/HamedMP/matrix-os/pull/2364) documents the previous split between regular Discord OAuth and bot sends. [ENG-669](https://linear.app/matrix-os/issue/ENG-669) tracks this connector under [ENG-660](https://linear.app/matrix-os/issue/ENG-660).

An owner links their Discord identity with Matrix. They can list their guilds, discover channels that both they and the registered Matrix bot can view, read accessible guild channel history, and approve a bot-authored send. Discord's account OAuth grants membership reads. A Discord administrator installs the Matrix bot independently with the required channel permissions. The guild administrator can remove it at any time. Owner disconnect revokes the user grant and leaves the shared guild installation in place.

In Web Connect Apps, an owner who closes the sign-in window can select **Stop waiting** and retry immediately. Discord shares this control with the Matrix-owned Google, Linear, Slack and GitHub flows. It ends only the local wait for that attempt. An earlier response cannot finish a newer attempt. Stopping the wait preserves the saved account and does not withdraw consent already submitted to the provider.

## Authority and failure handling

| Path | Authority | Scope |
| --- | --- | --- |
| Connect Apps /connect and Discord OAuth launcher | Existing owner authentication | Short-lived state bound to the owner, service and browser. Authorization code exchange uses PKCE and fixed Discord endpoints. |
| Discord OAuth callback | Public GET with one-use state, browser proof and Discord issuer | Persist encrypted tokens and immutable Discord subject only under current owner-deletion admission. |
| Existing read and write routes | Current owner and exact Discord connection or the scoped installed-app or Matrix Core authority | Require a current guild membership under the selected user OAuth grant. Discord's bot grant is confined to the fixed API and the verified channel. Membership and permissions are checked fresh for every action. Writes retain the upstream owner approval and consume it immediately before the send. |
| Existing refresh, disconnect and account deletion routes | Owner or existing deletion authority | Serialized rotating token refresh with durable revision and revocation fencing. Retired Pipedream grants stay visible when cleanup requires them. |

Provider calls use a common finite request deadline, reject redirects and cap response data. Validate snowflakes and Discord response identities before reuse. List guilds with the user OAuth grant. Verify the requesting bot belongs to the selected OAuth application before using it. List channels with the bot only after user guild membership is verified. Apply Discord's role and member overwrites to the OAuth user's guild permissions and omit inaccessible channels. For history and send, obtain Discord-computed channel permissions for the same user and use the exact checked channel ID. Private thread access needs verified membership or moderation permission. Bot REST permissions independently enforce bot access. Suppress automatic mentions when sending. A missing grant, permission, mismatched identity, timeout or provider failure produces a safe error. Ambiguous writes are never replayed.

The bot gets the linked member’s guild permissions from `GET /guilds/{guild.id}/permissions/member/{user.id}` and their channel permissions from `GET /channels/{channel.id}/permissions/member/{user.id}`. The channel endpoint applies the parent channel’s overwrites for threads. Both endpoints return a stringified `permissions` bitfield. [Guild Member Permissions](https://docs.discord.com/developers/resources/guild#get-guild-member-permissions) · [Channel Member Permissions](https://docs.discord.com/developers/resources/channel#get-channel-member-permissions)

## Installation and rollout

Platform startup reads `DISCORD_CONNECT_OAUTH_CLIENT_ID`, `DISCORD_CONNECT_OAUTH_CLIENT_SECRET`, `DISCORD_CONNECT_OAUTH_CALLBACK_URL`, `DISCORD_CONNECT_CREDENTIAL_ENCRYPTION_KEY`, and `DISCORD_CONNECT_BOT_TOKEN`. The callback must use `/api/integrations/discord/oauth/callback` on the Matrix app origin. Keep the bot and OAuth app dedicated to Connect Apps. Store secrets as platform bindings and configure test and production separately. Confirm Message Content Intent access where required for reading full history. Consent and Pipedream retirement are independent owner flags and default off. Verify with a test guild, then move existing owners through explicit reconnect. Review the consent and mixed-membership journeys with the integration owner and guild administrator before rollout.

Keep platform startup composition in the shared Workspace startup module. The follow-on stack should consolidate provider loading and routes there before adding more provider-specific branches to platform startup.

Verify the normal connect, refresh, list, read, approval and disconnect journey on Web Canvas, Web Desktop, Electron Desktop, Web Mobile and Native Mobile. Capture each affected surface in an authorized preview. The fixture lane checks wrong owner, missing guild membership, hidden channels, private thread membership and denied send. Discord DMs are outside this guild membership boundary. Age-restricted guild channels and their threads are withheld because the user grant does not establish eligibility to view age-restricted content. Update the public Connect Apps guide in the site repository after live verification.

[OAuth2](https://docs.discord.com/developers/topics/oauth2) · [Permissions](https://docs.discord.com/developers/topics/permissions) · [Channels](https://docs.discord.com/developers/resources/channel) · [Messages](https://docs.discord.com/developers/resources/message)
