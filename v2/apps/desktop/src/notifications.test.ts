import { expect, it } from "vite-plus/test";

import { notificationChannels, registerNotifications, type NotificationSender } from "./notifications";

type Listener = (
  event: Parameters<Parameters<typeof registerNotifications>[0]["isTrusted"]>[0],
  payload: unknown,
) => void;

const setup = (trusted: boolean) => {
  let listener: Listener | null = null;
  const created: { title: string; body: string; clicks: (() => void)[]; shown: boolean }[] = [];
  const sent: [string, string][] = [];
  const focused: NotificationSender[] = [];
  registerNotifications({
    ipc: {
      on: (channel, next) => {
        if (channel === notificationChannels.show) listener = next;
      },
    },
    isTrusted: () => trusted,
    isSupported: () => true,
    create: ({ title, body }) => {
      const record = { title, body, clicks: [] as (() => void)[], shown: false };
      created.push(record);
      return {
        onClick: (handler) => record.clicks.push(handler),
        onClose: () => undefined,
        show: () => {
          record.shown = true;
        },
      };
    },
    focus: (sender) => focused.push(sender),
  });
  const sender: NotificationSender = {
    mainFrame: {},
    isDestroyed: () => false,
    send: (channel, tag) => sent.push([channel, tag]),
  };
  const send = (payload: unknown) => listener?.({ senderFrame: { url: "app://matrix/" }, sender }, payload);
  return { send, created, sent, focused };
};

it("shows a valid notification and reports clicks back to the window", () => {
  const { send, created, sent, focused } = setup(true);
  send({ title: "fix-ci needs you", body: "claude", tag: "ses_fix-ci" });
  expect(created).toMatchObject([{ title: "fix-ci needs you", body: "claude", shown: true }]);
  created[0]?.clicks[0]?.();
  expect(focused).toHaveLength(1);
  expect(sent).toEqual([[notificationChannels.click, "ses_fix-ci"]]);
});

it("ignores untrusted senders and malformed payloads", () => {
  const untrusted = setup(false);
  untrusted.send({ title: "hi", body: "", tag: "a" });
  expect(untrusted.created).toEqual([]);
  const { send, created } = setup(true);
  send({ title: "", body: "", tag: "a" });
  send({ title: "x".repeat(121), body: "", tag: "a" });
  send({ title: "ok", body: "", tag: "../etc" });
  send({ title: "ok", body: "", tag: "a", extra: 1 });
  send("ok");
  expect(created).toEqual([]);
});
