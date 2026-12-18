# Live Control: how to test it locally

Run everything from the repo root, on this branch, on a Mac with Chrome and Node 24. Set `GEMINI_API_KEY` in your environment first.

## 1. The real bar, in a browser page (about 2 minutes)

```bash
pnpm --dir packages/gateway exec tsx "$PWD/.local/research/live-control-playground.mts"
```

Open http://127.0.0.1:4455. A Chrome window opens next to it: that is the screen being driven.

Try, in this order:

1. Click **Live Control**. Type `open http://127.0.0.1:8730/invoices`.
2. Type `add a task called Buy milk`. Watch Chrome.
3. Type `tick Write spec`.
4. Type `send the report to the team`. A card asks first. Try **Not now**, then again with **Allow**.
5. Click the microphone and say the same things out loud.
6. While it works, press Esc twice. It should stop.
7. Change **Action speed** below and save. Start a new session to feel the difference.

## 2. A Mac app (needs one permission from you)

```bash
pnpm --dir desktop run build:live-control-helper
```

Restart the playground from step 1. Next to the launcher, pick an app, for example **Notes on this Mac**.
The first time, it asks you to allow your terminal app under Accessibility. Allow it, pick the app again, then click **Live Control**.

Try `make a new note` or `click the search field and type hello`.

This is the part I could not check myself: reading and acting on a real app needs that permission.

## 3. Inside Matrix itself (shell and Electron Desktop)

The bar only shows when all three are true:

- the gateway runs with `MATRIX_LIVE_CONTROL_ENABLED=true` and has a Gemini Live connection,
- the PostHog flag `live_control` is on for you (flag id 419564),
- the Matrix Browser is installed on that computer.

In Electron Desktop the Mac-app picker shows only after step 2's build command.

## What to expect to be rough

- It sometimes adds a step you did not ask for, more often with voice.
- It waits for you to finish the sentence before acting.
- "Show me where X is" answers in the feed; nothing is drawn on the page yet.
- In Electron Desktop the embedded Matrix Browser hides while the bar is open.
- Released desktop builds do not include the Mac helper yet.
