/**
 * M1.5 "Where should agents run?" (`3221:5714`) on phones, shared by Native
 * and Web Mobile. Hamed's direction (2026-12-09): agents run free on the
 * person's own computer through matrix-node; Matrix cloud computers come later,
 * so the Figma frame's "A free cloud computer" option is not offered. The
 * action opens Add a computer (M19), where matrix-node's pairing code is
 * scanned or typed.
 */
export const OWN_COMPUTER_CHOICE = {
  title: "Where should agents run?",
  subtitle: "Free on your own computer · change any time",
  option: {
    title: "Use your own computer",
    badge: "Free",
    detail: "Your Mac, a Linux box, a Raspberry Pi or a server joins with matrix-node.",
    points: ["Runs while that computer is awake", "Uses your own subscriptions: Claude, Codex and more"],
  },
  steps: "On that computer, install matrix-node and run matrix-node pair. Then scan or type its code here.",
  action: "Add a computer",
} as const;
