# Employee mail · ENG-756 · section 72 / R-06

## Delegating an existing mailbox

The interactive owner connects their Workspace or Microsoft 365 account in Settings → Integrations. On the employee profile they select its connection and a provider-verified sending identity, grant inbox reading, and optionally authorize sending subject to the existing per-message approval. Mail continues to read the underlying connected account. Both the employee profile and the employee’s tab in Mail show up to ten recent messages received at or sent from the selected address. Outgoing mail is marked Sent. For aliases, the adapter checks the recipient on incoming mail and the sender on messages in the provider’s Sent folder. Saving an email as contact information confers no authority.

| Operation | Authority |
| --- | --- |
| Read mailbox settings, enumerate connections/identities, preview inbox | Interactive owner on the selected computer |
| Bind or revoke | Interactive owner, expected revision, active employee |
| Employee inbox and send | Direct employee runtime, live binding, exact connection and identity, current effect permissions and pause policy. Send also requires approval of recipient and contents. |

Store the binding in the owner's Postgres. Never copy provider credentials. Recheck the immutable connection ID and verified address before use. An alias shares its parent mailbox, so expose only mail addressed to the alias. A disconnect, account replacement, or revoked binding must stop future calls. For Exchange aliases, the admin must enable SendFromAliasEnabled to preserve the From address. The supported Workspace connection here is Gmail through the existing Integrations connector. Matrix-native Gmail pilot accounts additionally require an eligible processing route and a consent envelope. Employee delegation does not generate that envelope. Test profiles and Mail use provider fixtures on Web and Electron. Employee reads and per-message send approval run in private, tool-enabled employee chats. Publish a companion site docs PR before launch.

## Matrix-issued addresses · proposal for Hamed

Use SES regional receipt rules and outbound delivery on a dedicated employee subdomain. Matrix would own routing and inbox storage and expose a Mail adapter. A Google Workspace or Exchange licensed seat would provide a conventional mailbox and calendar, at per-seat cost and with a second identity lifecycle. Choose SES if Matrix Mail is the client and portability is satisfied by export. Choose hosted seats if IMAP, webmail or independent login is required.

Publish the chosen region's MX on the employee subdomain, SES DKIM selector CNAMEs and a separate custom MAIL FROM subdomain with its required MX and SPF. Monitor DMARC aggregate reports before enforcing quarantine then reject. Keep transactional product mail on its separate sending domain. Verify aligned DKIM/SPF, inbound delivery, replies and bounces using external test mailboxes before admitting a tenant.

Reserve normalized addresses uniquely per domain. Route using the SMTP envelope recipient, deduplicate provider events, store bounded MIME and attachments in owner storage and index messages in owner Postgres. Preserve Message-ID, References and In-Reply-To. Verify notification signatures, reject unknown recipients, suppress hard bounces and complaints, and quarantine retired names to prevent address takeover. Export before owner-directed deletion.

Proposed pilot caps are one approved recipient per send, 20 sends per employee per day and 100 per organization per day. Disable bulk sends and forwarding. Rate-limit incoming bytes and messages, scan attachments and stop outbound delivery on abuse or a complaint pending review. Ramp volume gradually, track complaints and hard bounces by tenant, and retain an operator kill switch and audit trail.

At illustrative SES à-la-carte rates, 10,000 single-recipient sends plus 10,000 receives of one chunk each cost about USD 2.90 before attachments, storage, transfer, scanning, compute and support. Mail Manager open ingress would add USD 50/month per endpoint if selected. Recheck region, plan and provider approval before a pilot. Hamed's decisions are domain, region, provider, retention, pilot caps and budget. This proposal authorizes no account, DNS, provisioning or spend. [SES pricing](https://aws.amazon.com/ses/pricing/)
