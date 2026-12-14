import { X } from "lucide-react";

type WindowCloseDotProps = { readonly onClose: () => void };

const WindowCloseDot = ({ onClose }: WindowCloseDotProps) => (
  <button
    type="button"
    aria-label="Close window"
    title="Close window"
    onClick={onClose}
    className="group grid size-3 place-items-center rounded-full bg-destructive app-no-drag"
  >
    <X className="size-2 text-background opacity-0 group-hover:opacity-100" strokeWidth={3} />
  </button>
);

export { WindowCloseDot };
