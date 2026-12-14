import { X } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type PointerEvent,
  type ReactNode,
  type SetStateAction,
} from "react";

import { currentToasts, dismissToast, subscribeToasts, type Toast, type ToastTone } from "../lib/toast";
import { Button } from "./button";

const visibleCount = 3;
const gap = 8;
const peek = 14;
const swipeDistance = 45;
const swipeVelocity = 0.11;

const toneDot: Record<ToastTone, string> = {
  "needs-you": "bg-status-needs-you",
  done: "bg-status-done",
  failed: "bg-status-failed",
  update: "bg-brand",
  info: "bg-status-info",
};

const subscribeMedia = (onChange: () => void) => {
  const query = window.matchMedia("(prefers-reduced-motion: reduce)");
  query.addEventListener("change", onChange);
  document.addEventListener("visibilitychange", onChange);
  return () => {
    query.removeEventListener("change", onChange);
    document.removeEventListener("visibilitychange", onChange);
  };
};
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const pageHidden = () => document.visibilityState === "hidden";

type Layout = {
  readonly index: number;
  readonly offset: number;
  readonly expanded: boolean;
  readonly frontHeight: number;
  readonly reduced: boolean;
};

type Swipe = {
  readonly x: number;
  readonly y: number;
  readonly startX: number;
  readonly startY: number;
  readonly at: number;
};

const useAutoDismiss = (toast: Toast, paused: boolean) => {
  const remaining = useRef(toast.durationMs);
  useEffect(() => {
    if (paused || toast.closing || !Number.isFinite(toast.durationMs)) return;
    const started = Date.now();
    const timer = setTimeout(() => dismissToast(toast.id), Math.max(remaining.current, 0));
    return () => {
      clearTimeout(timer);
      remaining.current -= Date.now() - started;
    };
  }, [toast.id, toast.closing, toast.durationMs, paused]);
};

type Heights = Readonly<Record<string, number>>;

const useHeight = (id: string, setHeights: Dispatch<SetStateAction<Heights>>) => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const report = () => {
      const height = node.offsetHeight;
      setHeights((current) => {
        if (current[id] === height) return current;
        const live = new Set(currentToasts().map((toast) => toast.id));
        return { ...Object.fromEntries(Object.entries(current).filter(([key]) => live.has(key))), [id]: height };
      });
    };
    const observer = new ResizeObserver(report);
    observer.observe(node);
    report();
    return () => observer.disconnect();
  }, [id, setHeights]);
  return ref;
};

const transformFor = (toast: Toast, layout: Layout, mounted: boolean, swipe: Swipe | null, out: string | null) => {
  const { index, offset, expanded, reduced } = layout;
  const y = expanded ? -offset : -index * peek;
  const scale = expanded ? 1 : 1 - index * 0.05;
  if (out) return out;
  if ((!mounted || toast.closing) && !reduced)
    return index === 0 ? "translateY(100%)" : `translateY(${y}px) scale(${scale})`;
  if (swipe) return `translate(${swipe.x}px, ${y + swipe.y}px) scale(${scale})`;
  return `translateY(${y}px) scale(${scale})`;
};

type ToastItemProps = {
  readonly toast: Toast;
  readonly layout: Layout;
  readonly paused: boolean;
  readonly setHeights: Dispatch<SetStateAction<Heights>>;
};

const ToastItem = ({ toast, layout, paused, setHeights }: ToastItemProps) => {
  const [mounted, setMounted] = useState(false);
  const [swipe, setSwipe] = useState<Swipe | null>(null);
  const [out, setOut] = useState<string | null>(null);
  const content = useHeight(toast.id, setHeights);
  useAutoDismiss(toast, paused);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  const hidden = layout.index >= visibleCount && !layout.expanded;
  const behind = layout.index > 0 && !layout.expanded;

  const onPointerDown = (event: PointerEvent<HTMLLIElement>) => {
    if (event.button !== 0 || (event.target instanceof Element && event.target.closest("button"))) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setSwipe({ x: 0, y: 0, startX: event.clientX, startY: event.clientY, at: Date.now() });
  };
  const onPointerMove = (event: PointerEvent<HTMLLIElement>) => {
    if (!swipe) return;
    const dx = Math.max(event.clientX - swipe.startX, 0);
    const dy = Math.max(event.clientY - swipe.startY, 0);
    setSwipe({ ...swipe, x: dx > dy ? dx : 0, y: dy >= dx ? dy : 0 });
  };
  const onPointerUp = () => {
    if (!swipe) return;
    const distance = Math.max(swipe.x, swipe.y);
    const velocity = distance / Math.max(Date.now() - swipe.at, 1);
    setSwipe(null);
    if (distance < swipeDistance && velocity < swipeVelocity) return;
    setOut(swipe.x > swipe.y ? "translateX(110%)" : "translateY(100%)");
    dismissToast(toast.id);
  };

  return (
    <li
      role={toast.tone === "needs-you" || toast.tone === "failed" ? "alert" : "status"}
      aria-atomic="true"
      aria-hidden={hidden || toast.closing ? true : undefined}
      data-swiping={swipe ? "" : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => setSwipe(null)}
      style={{
        transform: transformFor(toast, layout, mounted, swipe, out),
        opacity: !mounted || toast.closing || hidden ? 0 : 1,
        zIndex: visibleCount * 4 - layout.index,
        height: behind ? layout.frontHeight : undefined,
        pointerEvents: hidden || toast.closing ? "none" : undefined,
      }}
      className="absolute right-0 bottom-0 w-85 origin-bottom touch-none overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-[0_8px_24px_var(--shadow-float),0_1px_2px_var(--shadow-contact)] transition-[transform,opacity] duration-400 ease-[ease] select-none data-swiping:transition-none motion-reduce:transition-opacity"
    >
      <div
        ref={content}
        className={`flex flex-col gap-2.5 p-3 transition-opacity duration-400 ${behind ? "opacity-0" : "opacity-100"}`}
      >
        <div className="flex items-start gap-2.5">
          <span aria-hidden="true" className="grid h-4.5 w-4 shrink-0 place-items-center">
            <span className={`size-2 rounded-full ${toneDot[toast.tone]}`} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <p className="text-body font-medium text-pretty">{toast.title}</p>
            {toast.body === null ? null : <p className="text-small text-pretty text-muted-foreground">{toast.body}</p>}
          </div>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => dismissToast(toast.id)}
            className="relative grid size-4.5 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none before:absolute before:-inset-1.5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5"
          >
            <X aria-hidden="true" />
          </button>
        </div>
        {toast.action === null ? null : (
          <ToastActions>
            <Button
              variant="secondary"
              onClick={() => {
                toast.action?.onSelect();
                dismissToast(toast.id);
              }}
            >
              {toast.action.label}
            </Button>
            <Button variant="ghost" onClick={() => dismissToast(toast.id)}>
              Dismiss
            </Button>
          </ToastActions>
        )}
      </div>
    </li>
  );
};

const ToastActions = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex items-center gap-1.5 pl-6.5">{children}</div>
);

const Toaster = ({ label = "Notifications" }: { readonly label?: string }) => {
  const toasts = useSyncExternalStore(subscribeToasts, currentToasts, currentToasts);
  const reduced = useSyncExternalStore(subscribeMedia, reducedMotion, () => false);
  const hiddenPage = useSyncExternalStore(subscribeMedia, pageHidden, () => false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [heights, setHeights] = useState<Heights>({});

  const front = toasts.toReversed();
  const live = front.filter((toast) => !toast.closing);
  const expanded = (hovered || focused) && live.length > 0;
  const heightOf = (id: string) => heights[id] ?? 0;
  const frontHeight = heightOf(live[0]?.id ?? front[0]?.id ?? "");
  const total = live.reduce((sum, toast) => sum + heightOf(toast.id), 0) + gap * Math.max(live.length - 1, 0);

  const layouts = front.map((_, position): Layout => {
    const ahead = front.slice(0, position).filter((toast) => !toast.closing);
    const offset = ahead.reduce((sum, toast) => sum + heightOf(toast.id) + gap, 0);
    return { index: ahead.length, offset, expanded, frontHeight, reduced };
  });

  return (
    <section aria-label={label} className="pointer-events-none fixed right-4 bottom-10 z-50">
      <ol
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
        }}
        style={{ height: expanded ? total : frontHeight }}
        className="pointer-events-auto relative w-85"
      >
        {front.map((toast, position) => {
          const layout = layouts[position];
          return layout === undefined ? null : (
            <ToastItem
              key={toast.id}
              toast={toast}
              layout={layout}
              paused={expanded || hiddenPage}
              setHeights={setHeights}
            />
          );
        })}
      </ol>
    </section>
  );
};

export { Toaster };
