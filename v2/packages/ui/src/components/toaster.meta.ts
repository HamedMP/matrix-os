import type { ComponentMeta } from "../meta";

export const toasterMeta = {
  component: "Toaster",
  whenNotToUse: [
    {
      when: "Something the person must answer before the work can go on",
      why: "Toasts leave by themselves and can be swiped away; a lost question blocks the agent.",
      instead: "the Needs you inbox or a <Dialog>",
    },
    {
      when: "Explaining a gesture while it happens (hold ⌘Q to quit)",
      why: "Toasts stack in a corner and stay for seconds; a gesture hint sits centred and follows the key.",
      instead: "<HoldHint>",
    },
    {
      when: "An error next to the field or button that caused it",
      why: "The fix belongs beside the control, not in a corner the eye has to travel to.",
      instead: "inline error text or <StateMessage>",
    },
  ],
  limits: { maxLabelChars: 60 },
  aliases: ["toast", "Sonner", "snackbar", "notification banner"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    'Mount <Toaster /> once at the root, then call toast({ title: "fix-ci needs you", body: "claude on Main computer", tone: "needs-you", action: { label: "Review", onSelect: jump } }) from @mos/ui/lib/toast.',
} satisfies ComponentMeta;
