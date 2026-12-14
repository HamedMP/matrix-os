export const variants = {
  base: "bg-background p-4 text-left",
  active: "focus-visible:ring-red-500", // flag raw-color
  focused: "sm:hover:!bg-blue-500", // flag raw-color
  selected: "data-[state=open]:text-unknown", // flag unknown-token
  dynamic: (status: string) => `bg-status-${status}-tint`,
  invalid: "hover:border-no-such-role", // flag unknown-token
  custom: "w-[2px] p-(--space) text-[length:var(--size)]",
  tint: "#3b82f61a", // flag raw-color
};
