# Chat follow-up drafts

[ENG-699](https://linear.app/matrix-os/issue/ENG-699/suggest-the-next-message-in-the-chat-composer)

When a completed reply suggests a useful next step, the empty personal Chat composer can preview one message. Tab or activating the preview inserts the full text as an editable draft. Escape dismisses the preview for that reply. The draft uses the existing submission flow and requires the user to send it.

## Generation and security

| Route | Authorization | Change |
| --- | --- | --- |
| `POST /api/chats/:chatId/turns` | Existing authenticated Chat access. Request the suggestion only for the interactive personal owner. | Optional `followUpSuggestions=1` on first-party Web and Electron composer sends. |
| `GET /api/chats/:chatId`, `GET /api/chats/events` | Existing owner-scoped Chat detail and event authorization. | Supporting Web and Electron clients opt in to the bounded assistant metadata. |

The already-selected agent may append one bounded JSON selector as a final Markdown comment in its normal reply. The gateway renders one of seven predefined actions in English, Simplified Chinese, Traditional Chinese, Japanese, or Spanish. An optional quote must match one complete sentence in a text part of the current user request, including punctuation. The gateway presents it as context so that details such as model qualifiers stay together. Assistant examples, tool output, unsupported languages and malformed or ungrounded selectors cannot supply a draft. This adds no model call, credentials, tool, or run. The user's persisted input stays verbatim. The gateway checks the finished provider prompt with follow-up guidance against the provider input limits. When it exceeds those limits, the run uses the original prompt, and recovery keeps the original reply projection. Omit the suggestion when there is no useful continuation or a strict output format takes priority. Shared execution, Bot chats, project setup, context-bound Agent runs, automation, and slash commands do not request suggestions. The optional selector covers newly sent interactive turns. Queue dispatch and retries use their existing prompts.

Only the latest committed assistant reply from a completed run can supply a suggestion. The gateway intercepts the reserved suffix before streaming and saves validated draft text in a nullable column on the final message row. The stored reply parts and the durable outbox snapshot use the existing formats so a rolled-back gateway can still read the conversation. Chat detail and the in-memory post-commit live event project the optional wire part for capable personal owner clients. Replay refetches Chat detail through the current owner authorization. Upgrading an earlier Preview discards drafts embedded in the stored reply and invalidates the affected optional outbox snapshots while preserving reply text and replay cursors. Legacy responses, exports, and shared projections omit the draft. A private Run flag records whether the live dispatch used the trailer filter. Recovery applies the same projection only when the flag is set. Older Runs retain their raw reply text. The transcript and clipboard use only the reply text. Accepting never sends or grants permission. A nonempty draft, attachments, an active run or approval, and speech capture take precedence. Modified Tab shortcuts and IME events retain their existing handling.

## Surface verification

| Surface | Scenario |
| --- | --- |
| Web Desktop and Web Canvas | Open an ordinary personal Chat, accept the preview with Tab, edit the draft, and send it explicitly. Switch chats and check each draft stays scoped. |
| Electron Desktop | Repeat the keyboard flow in the rich editor. Verify focus, caret, and normal Tab navigation when no suggestion is present. |
| Web Mobile | Tap a preview and edit it before sending. |
| Native Mobile | Legacy wire and projection tests verify that Native receives ordinary reply content. The native composer has no suggestion affordance. |

The companion [documentation PR](https://github.com/FinnaAI/matrix-os-site/pull/385) updates the public user guide.

## Reference behavior

REA static analysis of the installed Codex renderer identified an editor prediction rendered separately from the input document and an accept transaction that writes the whole prediction as an editable draft. Evidence `ev_2c95a7b2f4f988eac771ac9919297d92457dbb67594c52083ddeecd99e982ff4`. Its server generation path was outside the selected artifact scope.
