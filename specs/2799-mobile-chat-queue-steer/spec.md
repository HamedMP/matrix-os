# Spec 2799: Queue and Steer on Native Mobile

**Status**: Draft. **Ticket**: [ENG-812](https://linear.app/matrix-os/issue/ENG-812). **Surface**: Native Mobile only (`apps/mobile`). The gateway, the contracts and Electron Desktop already have Queue and Steer; nothing there changes.

## Goal

People can send a message while the agent is still working. Until now Stop replaced Send during a run, so they had to wait.

## Behaviour

**Composer during a run.** It stays usable and shows Stop and Send.

- **Send** queues the message for the next turn.
- **Steer now** puts it into the current run. It is offered next to the words "Sends when the agent finishes" once there is something to send, and only when the active run reports `capabilitySnapshot.steering === "same_run"` and has no pinned context. Otherwise the words stand alone.
- The draft and its attachments stay in the composer, with Send busy, until the computer accepts them.

**Queued messages.** Listed above the composer in the order they will run. Each row's menu offers Steer now (same rule, and not for messages that reference an agent, a chat or a company drive), Edit, Move up, Move down and Delete.

- One change at a time per chat, as on Electron Desktop.
- Edit opens the message's words in the composer with Save and Cancel. Its attachments, model and access stay as queued. An unsent draft is set aside and comes back afterwards.
- Rows the person did not write (an agent's own answers and automations) are not listed, but keep their place when the list is reordered.

The Chats tab and an agent's own chat behave the same.

## Requests

All go to existing owner-authenticated gateway routes, with ids and bodies checked against `@matrix-os/contracts` before sending and answers checked after. Screens show fixed copy only, never the server's text.

| Action | Route | Revision |
| --- | --- | --- |
| Queue | `POST /api/chats/:chatId/queued-turns` | not enforced |
| Steer | `POST /api/chats/:chatId/runs/:runId/steer` | none; `expectedTurnId` |
| Steer a queued message | `POST …/runs/:runId/queued-turns/:queuedTurnId/steer` | not enforced; `expectedTurnId` |
| Edit, delete | `PATCH`, `DELETE …/queued-turns/:queuedTurnId` | enforced |
| Reorder | `PATCH …/queued-turns/order` | enforced |

The server's queue is the only truth. The app keeps no copy on the phone: the list comes from the chat detail and its event stream, so it survives a restart and follows other devices.

## Failure cases

| Case | Result |
| --- | --- |
| No answer, 408 or 5xx | Not known. The message stays in the composer with its request id. Sending it unchanged repeats the same request, even after the run has ended. If the chat shows that it arrived, the composer is cleared. |
| Refused (409) because the run just ended, Queue | Sent as a normal message under the same id |
| Refused because the run just ended or changed, Steer | Kept in the composer; the person can queue or send it |
| Steer not confirmed, then refused on the repeat | It may have arrived. The app says so and does not resend by itself. |
| 20 messages already queued | "The queue is full" and the message stays in the composer |
| Edit, delete or reorder at an old revision | Text streaming moves the revision many times a second, so the app repeats the change at the newest revision for up to 10 seconds, then reports that it failed |
| A message starts while it is being edited | Editing ends. Changed words go to the composer's draft. |
| The person opens another chat meanwhile | The answer, the error and the cleared draft belong to the chat it was sent from |
| Another account or computer is chosen | Everything in progress is dropped |

## Limits

One request in flight per chat for the composer and one for the list; state is kept for at most 16 chats. Requests time out after 15 seconds each. No polling is added.

## Out of scope

Drag to reorder, referencing agents, chats or drives from the mobile composer, shared chats (the server refuses to queue there), and keeping an unsent draft after the app is closed.

## Acceptance checks

1. During a run, Send adds a row and the reply continues; the row runs next and appears once in the chat.
2. Steer now adds the message to the current run. It is absent for an agent that cannot be steered.
3. Edit, Move, Delete and Steer on a row work while text is streaming, and show on another device.
4. With the connection cut during Send, the words stay, and sending again leaves one message on the server.
5. A run that ends as Send is pressed still delivers the message once.
6. After closing and opening the app the queue is still listed.
7. iOS and Android: keyboard open, light and dark, largest text size, screen reader labels.
