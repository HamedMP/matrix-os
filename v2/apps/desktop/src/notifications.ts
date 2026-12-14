import { SystemNotification } from "@mos/contracts";

export type ShownNotification = {
  readonly onClick: (listener: () => void) => void;
  readonly onClose: (listener: () => void) => void;
  readonly show: () => void;
};

export type NotificationSender = {
  readonly mainFrame: unknown;
  readonly isDestroyed: () => boolean;
  readonly send: (channel: string, tag: string) => void;
};

type IpcEvent = { readonly senderFrame: { readonly url: string } | null; readonly sender: NotificationSender };

type Options = {
  readonly ipc: { readonly on: (channel: string, listener: (event: IpcEvent, payload: unknown) => void) => unknown };
  readonly isTrusted: (event: IpcEvent) => boolean;
  readonly isSupported: () => boolean;
  readonly create: (options: {
    readonly title: string;
    readonly body: string;
    readonly silent: true;
  }) => ShownNotification;
  readonly focus: (sender: NotificationSender) => void;
};

export const notificationChannels = { show: "notification:show", click: "notification:click" } as const;

const maxShown = 20;

export const registerNotifications = ({ ipc, isTrusted, isSupported, create, focus }: Options) => {
  const shown = new Set<ShownNotification>();
  ipc.on(notificationChannels.show, (event, payload) => {
    if (!isTrusted(event) || !isSupported()) return;
    const parsed = SystemNotification.safeParse(payload);
    if (!parsed.success) return;
    const { title, body, tag } = parsed.data;
    const notification = create({ title, body, silent: true });
    shown.add(notification);
    for (const old of shown) {
      if (shown.size <= maxShown) break;
      shown.delete(old);
    }
    notification.onClose(() => shown.delete(notification));
    notification.onClick(() => {
      shown.delete(notification);
      if (event.sender.isDestroyed()) return;
      focus(event.sender);
      event.sender.send(notificationChannels.click, tag);
    });
    notification.show();
  });
};
