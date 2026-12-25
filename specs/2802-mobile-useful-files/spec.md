# Spec 2802: Useful Files on Native Mobile

**Status**: In progress. **Ticket**: [ENG-815](https://linear.app/matrix-os/issue/ENG-815). **Surface**: Native Mobile only (`apps/mobile`). The gateway, the contracts and Electron Desktop already have every route and rule used here; nothing there changes.

## Goal

People can open the files their agents talk about, find any file on their computer, and rename or delete it from the phone. Until now a file link in a chat did nothing, search covered only the top folder, and files could only be created.

## Behaviour

**Open a file from a chat.** A tap on a file link in a reply opens the file above the chat. Back returns to the same place in the chat. The accepted forms are Desktop's:

| Written as | Opens |
| --- | --- |
| `/home/matrix/home/…`, `file:///home/matrix/home/…`, `~/…`, `/files/…` | The file in the owner's home |
| `docs/plan.md`, `./docs/plan.md` | The file in the folder the reply was written in: its project or worktree, or the chat's own folder when it has no project. The phone knows that folder from the commands in the chat; without one it starts in the home, as Desktop does |
| Any of these with `:42`, `:42:7` or `#L42` | The same file; the line is dropped |
| `` `docs/plan.md` `` (code with a folder and an extension) | The same file, as on Desktop. Other code still copies on a tap. |

Everything else that is not `http`, `https` or `mailto` stays plain text: other schemes, other absolute paths, and any path with `..`. A link that turns out to name a folder opens that folder. A link in a chat shared by someone else stays inert, because the file is on their computer.

**Markdown files** open formatted, drawn by the chat's own Markdown renderer. An item in the file's menu shows the raw text. Links inside follow the same rules, from the folder of that file; `../` works there as long as it stays inside the home or the project. A path in code is followed only when it names the home, because a project's own files usually write such paths from the top of the project.

**Search.** The search field in Files looks through all folders by name. Matches in the open folder show at once; the rest follow. Each result names its folder. A tap opens the file or folder. "Show more results" asks for a longer list when the computer stopped early.

**Rename.** In the menu of a file or folder, and of an open file. The dialog stays open, with what was typed, until the computer accepts the name. A name that is already taken is refused; nothing is ever replaced.

**Move to Trash.** Desktop's wording. It asks first, then a note offers Undo for 6 seconds, longer with a screen reader. Undo puts the item back where it was.

Rename and Move to Trash are not offered for the system folders Desktop protects, or for a file opened from a project folder outside the home.

## Content search

Left out. The route reads every text file under the same 5-second limit as the name search, so asking for contents cuts off names that would otherwise be found. Desktop does not ask for it either.

## Security

| Boundary | Rule |
| --- | --- |
| Auth | Existing owner-authenticated routes only, with the signed-in person's token |
| Link text | Untrusted. Resolved by `@matrix-os/contracts` to a home or project reference, never to a URL or another scheme |
| Paths | Checked before sending; the gateway checks them again, follows no symbolic link out of the root, and answers 404 outside it |
| Answers | Validated before use. Screens show fixed copy only, never the server's text |
| Files | Shown as text, formatted text or an image. No HTML or script from a file runs |

## Requests

`GET /api/file-previews/metadata` and `/content`, `GET /api/files/list`, `/stat` and `/search`, `POST /api/files/rename`, `/delete` (`withUndo`) and `/trash/restore`. A new search cancels the one before it. Every request has the app's normal timeout. Changes are sent once, never repeated on their own, and nothing is queued while offline.

A file's text is kept only while it is on screen, up to 512 KB, and never written to the phone's storage.

The server is the only truth: a change shows in the lists after the computer confirms it. Any refusal, and any answer that got lost, reads the lists again.

## Failure cases

| Case | Result |
| --- | --- |
| File missing, or link to a file that never existed | "This file could not be found." |
| Over 512 KB | "This file is too large to preview here." with its size |
| A type the phone cannot show | "This type of file cannot be previewed here." |
| A picture that does not load | "This file could not be opened." with Try again |
| Offline, no answer, 503 | "Your computer did not answer." with Try again. Anything already on screen stays, with a note that it could not be refreshed |
| Search could not finish | "Other folders could not be searched." with Try again. Matches in the open folder stay |
| The computer stopped a search early (5 seconds) | The matches it found, and those from the same search before, stay with a note that some may be missing, and Search again |
| Folder deleted elsewhere | "This folder could not be found." |
| Name already taken, also when taken a moment ago (409) | The dialog says so and stays open |
| Renamed or deleted elsewhere (404) | "This file is no longer there." It leaves the list |
| Another file or folder put at the path while the dialog was open | "This file changed on your computer, so it was not moved to Trash. Check it and try again." Nothing is changed, the dialog closes and the folder is read again. The same for a rename |
| Rename or delete answer lost | The folder is read again and decides: a rename that was made counts as done, and a file still in its place can be tried again |
| Undo refused because the place is taken (409) | "The original location is occupied or unavailable." The item stays in the Trash |
| Undo did not reach the computer | "Could not restore from Trash." with Try again |
| Signed out, or another account or computer chosen meanwhile | The answer reaches only the lists of the account and computer it was sent for. An open dialog, a note and its Undo go away, and a late answer says nothing |

**Which file a dialog is about.** The app reads the file's type and creation time (`/api/files/stat`) when the dialog opens and again right before the change, and asks for the change only when both are the same. Editing a file in place keeps them. A program that saves by writing a new file changes them, and the person is asked to check. When the first read fails, the type and creation time from the list count; for a folder or a search result that is the type alone.

**Known limits.** The gateway takes only a path for a rename or a delete, so a file swapped in the moment between the last read and the change would still be changed. Closing that needs the gateway to compare the file itself. The gateway also checks that a new name is free just before it renames. Two devices choosing the same name in the same instant could still collide. Both need a server change and are not part of this work.

## Out of scope

Editing files, moving files between folders, selecting several files, a Trash screen, and server changes. Public documentation for Files belongs in the documentation site's own repository, after this ships.

## Acceptance checks

1. Each link form above opens the right file; `file:///etc/passwd`, `../../x` and other schemes never open.
2. Back from a file returns to the same place in the chat.
3. A Markdown file opens formatted, switches to raw text and back, and its relative links work.
4. Search finds a file three folders deep, and a slow earlier search never replaces a newer one.
5. Rename and Move to Trash work from a list, from search and from an open file. Undo restores the item.
6. A refused change leaves the list correct, with a clear message.
7. iOS and Android: light and dark, largest text size, screen reader labels and actions, Reduce Motion.
