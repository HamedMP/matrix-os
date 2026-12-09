# 2799 · Simple mode (Figma section 52, "Non-technical mode")

- Ticket: ENG-768 (WS-12 owner; assigned by the orchestrator, 2026-12-09). Parent ENG-756.
- Figma: section `3142:107999`.
  - 31.1 Home `3136:80131`
  - 31.2 Automations `3136:80751`
  - 31.3 Approvals `3136:81387` (WS-4)
  - 31.4 A result `3136:81980`
  - Shared: `Studio/Info tip` `3386:236729` (section 88)
- Shell slot: WS-3, `requests/ws12-to-ws3-simple-mode-slot.md`.

## Goal
Someone who doesn't write code runs their work from one calm place. They see what needs their OK, what Matrix is doing for them and what got done, and they can describe an automation in plain words. They never see terminals, computers or agents unless they switch to Studio.

## Surfaces
| Surface | Scope |
| --- | --- |
| Electron Desktop (Studio) | Yes: the reference surface |
| Web Desktop and Web Canvas (Studio) | Yes, same shared components |
| Web Mobile | No: the 82 Mobile sections have their own frames |
| Native Mobile | No: the 82 Mobile sections have their own frames |

Platform chrome comes from the Studio shell (WS-3).

## Behaviour
- **S1 Mode:** Studio has a mode, `studio` or `simple`, persisted per owner and synced (WS-3). The Simple sidebar footer reads "Simple mode · Switch to Studio"; Studio offers a way back (⌘K "Switch to Simple mode", View menu). Switching changes only the sidebar and the default tab; open tabs stay.
- **S2 Sidebar (Simple):** organization header (avatar initials, org name, "{team} · {person}"), then Home, Tasks, Automations, Approvals (count of items waiting), Results, Apps. Counts are live; a zero count hides.
- **S3 Home (31.1):**
  - "Good {morning|afternoon|evening}, {first name}", with "{n} need approval · {m} done yesterday".
  - The shared Chat composer, sending to the owner's default chat.
  - Three suggestion chips that prefill the composer.
  - Three cards:
    - **Needs your OK:** up to 3 items with Review (primary on the first).
    - **Running for you:** up to 3, with a Running or Scheduled pill.
    - **Done today:** up to 3, with "Saved about {h} hours" and a Done pill.
  - Each card links to its list. Empty cards say so in one line.
- **S4 Automations (31.2):**
  - Title and "New automation".
  - A "Describe a rule" input that starts a chat draft of the automation.
  - Rows: icon, name, schedule or trigger line, runs count, "{h} h saved / week" pill (green when on, muted when off), and an on/off switch (optimistic, revision-checked).
- **S5 Result (31.4):**
  - Title with a Done pill, plus Share and "Ask a follow-up".
  - A one-paragraph summary.
  - A chart for numeric series (bars; the best value highlighted), then Sources (connector icon, name, row count).
- **S6 Tasks, Approvals, Results, Apps:**
  - Approvals is WS-4's 31.3.
  - Tasks and Results are plain lists of the same items as the Home cards.
  - Apps opens the existing launcher.
- **Less text:** secondary detail goes behind the `Studio/Info tip` primitive (88), not into extra lines.

## Data (UI first, backend after)
- Phase 1: every page reads a typed `SimpleModeClient` (contracts schemas) backed by fixture data, so all frames are testable in the dev build behind the `studio_v2_simple_mode` flag.
- Phase 2 producers:
  - approvals: WS-4 inbox
  - automations and runs: WS-6 rabbits/routines
  - results: run outputs
  - counts: aggregates

  The client then switches to the SDK operations (D14/D15) without UI changes.

## Security and failure modes
- Read-only aggregates are owner-scoped. Switching an automation on or off is a mutation, guarded by revision; a conflict keeps the user's choice visible with "Their change / Keep mine".
- Every list is capped (Home cards 3, lists paged at 50). Strings shown are allowlisted, with generic errors.
- Loading, empty, offline/stale and error states for each page. A failed toggle reverts with a one-line error.

## Acceptance
- A1: switching Studio → Simple → Studio keeps open tabs, and the mode survives a reload, on Electron and Web.
- A2: 31.1, 31.2 and 31.4 match Figma in Light and Dark at 1440×900 (visual QA), with fixture data.
- A3: a keyboard-only user reaches every action. Info tips open on focus and close on Escape.
- A4: an automation toggle is optimistic and survives a 409 without losing the user's choice.

## Risks
- Overlap with WS-4 (Approvals) and WS-6 (automations): the producers own the data, and this spec only presents it.
- The mode entry point from Studio has no Figma frame yet (copy-pass and WS-3 to confirm).
