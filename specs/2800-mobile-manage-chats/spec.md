# Spec 2800: Manage Chats on Native Mobile

**Status**: In progress. **Ticket**: [ENG-814](https://linear.app/matrix-os/issue/ENG-814). **Surface**: Native Mobile only (`apps/mobile`). The gateway, the contracts and Electron Desktop already have every action; nothing there changes.

## Goal

People can organise their chats on the phone with the actions Electron Desktop has. Until now a long press on a chat only copied its ID.

## Behaviour

**Chat menu.** A long press on a chat opens it in the side panel, in search results and in a project's list. An open chat has the same menu behind a "…" in its top bar. The order and labels are Desktop's:

Pin or Unpin · Rename · Mark as read or unread · Archive · Copy chat ID · Delete

- Archive and Delete are disabled while the chat works. The menu then says "Stop the chat first to archive or delete it."
- While one change to a chat is on its way, its other changes are disabled, so a double tap sends one request.
- VoiceOver and TalkBack list the same actions on the row itself.

**Pin.** Pinned chats sit in their own group at the top of the side panel and in no other group, as on Desktop.

**Rename.** A dialog with the name (1 to 160 characters). It stays open, with what was typed, until the computer accepts it.

**Archive.** The chat leaves the lists at once. A note offers Undo for 6 seconds, longer with a screen reader.

**Delete.** Always asks first and says that it can't be undone: the server removes the chat and its messages. The dialog stays until the computer confirms.

**Archived chats.** A row in the side panel opens a screen that lists archived chats, newest first, with search, Restore and Delete.

**The open chat.** It is left only after the computer confirms. The chat screen then shows a new chat, and a chat opened from a project goes back to the project. Undo opens it again if nothing else was opened; for a chat opened from a project, it only returns to the lists.

## Who can do what

The routes accept only chats owned by the signed-in person and answer 404 for any other.

| Chat | Actions |
| --- | --- |
| The person's own, also when they share it with others | All |
| Shared by someone else ("Shared with me") | None. These chats come from the collaboration routes, which have no such actions. |
| An agent's own chat | None. It belongs to the agent, which has its own Archive in the Agents tab. Deleting the chat would also break its link to the agent, for good. The lists leave it out, and the computer is asked whose chat it is before any archive or delete. |

## Requests

All go to existing owner-authenticated routes under `/api/chats`: `PATCH :id/user-state`, `/title`, `/read-state` and `/lifecycle`, `DELETE :id`, `DELETE :id/archived`, and the list and search with `lifecycle`. Ids, queries and bodies are checked against `@matrix-os/contracts` before sending, and answers after. Screens show fixed copy only, never the server's text. Every request has the app's normal timeout.

The normal lists and search now ask for `lifecycle=active`. Without it the server also returns archived chats.

The server is the only truth. A change in flight is drawn over the lists rather than written into them, so a refusal needs no undo step and a refresh in the meantime cannot bring the old state back. The confirmed answer is then written to the lists and they are read again. Nothing is queued while offline.

## Failure cases

| Case | Result |
| --- | --- |
| Offline, no answer, 503 | The list goes back and a note says what failed. Rename and Delete keep their form open with the reason. |
| The chat changed elsewhere (409) | Read again. An archive, restore, pin or read mark is repeated once at the new revision, because the wish is still the same. |
| It started working meanwhile (409) | "This chat is working. Stop it first, then archive it." |
| Renamed elsewhere while the form was open | The form names the new title and asks to save again, so nobody's name is replaced unseen. |
| Archived chat changed or restored elsewhere before Delete | Nothing is deleted. The list is read again and the dialog says so. |
| Deleted elsewhere (404) | The chat leaves the lists: "This chat no longer exists." |
| Delete repeated after a lost answer | Same request id; the server answers with the first deletion. |
| Another account or computer is chosen meanwhile | The answer is written only to the lists of the account and computer it was sent for. Its note, Undo and dialog go away with them. |

At most one change per chat is in flight. No polling, timers or stores are added beyond the note's own timer.

## Out of scope

Moving a chat to a project, selecting several chats, opening an archived chat to read it (restore it first), and other surfaces.

## Acceptance checks

1. Each action works from the side panel, from search, from a project and from the open chat, and shows on another device.
2. Undo brings an archived chat back to its place.
3. A refused change returns the list to how it was, with a message.
4. Archive and Delete are disabled during a run, and refused with a clear message if the run started a moment ago.
5. Archiving or deleting the open chat leaves it. A refusal does not.
6. An archived chat can be found by search, restored and deleted.
7. iOS and Android: light and dark, largest text size, screen reader labels, Reduce Motion.
