# Spec 2799: Queue and Steer on Native Mobile

**Status**: Built. **Ticket**: [ENG-812](https://linear.app/matrix-os/issue/ENG-812). **Surface**: Native Mobile only (`apps/mobile`). The gateway, the contracts and Electron Desktop already have Queue and Steer; nothing there changes.

## Goal

People can send a message while the agent is still working. Until now Stop replaced Send during a run, so they had to wait.

## Behaviour

**Composer during a run.** It stays usable and shows Stop and Send, on the Chats tab and in an agent's own chat.

- **Send** queues the message for the next turn. Once there is something to send, a line above the buttons says "Sends when the agent finishes".
- **Steer now**, on that line, puts it into the current run. It is there only when the active run reports `capabilitySnapshot.steering === "same_run"` and has no pinned context.
- The draft and its attachments stay in the composer, with the button busy, until the computer accepts them. What is typed meanwhile stays. A tap on Send, Steer now or Save takes all the text in the input, also keys that a busy phone has not drawn yet.

**Queued messages.** Listed above the composer in the order they will run. A tap on one opens a sheet with Steer now (same rule, and not for messages that reference an agent, a chat or a company drive), Edit, Move up, Move down and Delete. What cannot be done is left out.

- Edit opens the message's words in the composer with Save and Cancel. Its attachments, model and access stay as queued. An unsent draft is set aside and comes back afterwards.
- Rows the person did not write (an agent's own answers and automations) are not listed, but keep their place when the list is reordered.

## Requests

All go to existing owner-authenticated routes under `/api/chats/:chatId`: `queued-turns`, `queued-turns/order`, `queued-turns/:id`, `runs/:runId/steer` and `runs/:runId/queued-turns/:id/steer`. Ids and bodies are checked against `@matrix-os/contracts` before sending and answers after. Screens show fixed copy only, never the server's text.

The server's queue is the only truth. The app stores no copy: the list comes from the chat detail and its event stream, so it survives a restart and follows other devices.

## Failure cases

| Case | Result |
| --- | --- |
| No answer, 408 or 5xx | The message stays in the composer with its request id. Sending it unchanged repeats the same request, even after the run has ended. If the chat shows that it arrived, the composer is cleared. |
| Queue refused (409) because the run just ended | Sent as a normal message under the same id |
| Steer refused because the run just ended or changed | Kept in the composer; the person can queue or send it |
| The computer says the agent did not get a steered message | The app says so and keeps it |
| Steer not confirmed, then refused on the repeat | It may have arrived. The app says so and does not resend by itself. |
| 20 messages already queued | "The queue is full" and the message stays in the composer |
| Edit, delete or move at an old revision | The computer refuses it when another device changed the same thing. An older one refuses it whenever the chat moved on, which streaming text does many times a second. So the app reads the chat, checks the change against it, and repeats it for up to 10 seconds, then reports it as failed. |
| A message changes on another device while it is edited or deleted here | Save and Delete stop, show the new message and say that it changed; a second tap goes through. For Save only the words count, and an attachment added there is kept. |
| The order changes on another device while a message is moved here | A move only trades two neighbours, so the rest of the new order is kept. If they are not neighbours any more, nothing moves and the app says so. |
| The answer to a change comes after a newer event | It does not say how new it is, so it is shown only while the phone's copy is the one the change was asked from. Otherwise the chat itself is shown, read again when it does not have the change yet. |
| A message starts while it is edited or deleted | Editing ends and changed words go to the draft; for a delete, a short note says it has started |
| Another chat is opened meanwhile | The answer, the error and the cleared draft belong to the chat it was sent from |
| Another account or computer is chosen | Everything in progress is dropped |

One request is in flight per chat for the composer and one for the list, as on Electron Desktop. State is kept for at most 16 chats. No polling is added.

## Out of scope

Drag to reorder, referencing agents, chats or drives from the mobile composer, shared chats (the server refuses to queue there), and keeping an unsent draft after the app is closed.

## Acceptance checks

1. During a run, Send adds a row and the reply continues; the row runs next and appears once in the chat.
2. Steer now adds the message to the current run and scrolls to it. It is absent for an agent that cannot be steered.
3. Edit, Move, Delete and Steer on a row work, and show on another device. The queue is still listed after closing and opening the app.
4. With the connection cut during Send, the words stay, and sending again leaves one message on the server. So does a run that ends as Send is pressed.
5. iOS and Android: keyboard open, light and dark, largest text size, screen reader labels.
