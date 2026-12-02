"use client"

import { GettingStartedBlocker, useWindowBounds } from "@matrix-os/ui";
import * as React from "react"
import { XIcon } from "@/lib/hugeicons"
import { Dialog as DialogPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

const ModalContext = React.createContext(true)

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <ModalContext value={props.modal !== false}><DialogPrimitive.Root data-slot="dialog" {...props} /></ModalContext>
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/50",
        className
      )}
      {...props}
    />
  )
}

/** Reports when Radix has the content open, since DialogContent itself stays mounted. */
function MountSignal({ onChange }: { onChange: (mounted: boolean) => void }) {
  React.useLayoutEffect(() => {
    onChange(true)
    return () => onChange(false)
  }, [onChange])
  return null
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  overlayStyle,
  portalContainer,
  style,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
  overlayStyle?: React.CSSProperties
  portalContainer?: HTMLElement | null
}) {
  const modal = React.useContext(ModalContext)
  const contained = Boolean(portalContainer)
  const alert = props.role === "alertdialog" && !contained
  const [anchor, setAnchor] = React.useState<HTMLElement | null>(null)
  const [mounted, setMounted] = React.useState(false)
  // Alerts dim and center on the window that asked, not the whole desktop.
  const bounds = useWindowBounds(anchor, alert && mounted)
  return (
    <>
    {alert && <span ref={setAnchor} hidden />}
    <DialogPortal data-slot="dialog-portal" container={portalContainer ?? undefined}>
      <DialogOverlay className={cn(contained && "absolute", alert && "backdrop-blur-xs")} style={{ ...overlayStyle, ...(bounds ? { ...bounds, right: "auto", bottom: "auto" } : {}) }} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          "bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border p-6 shadow-lg duration-200 outline-none sm:max-w-lg",
          contained ? "absolute max-h-[calc(100%-2rem)] overflow-hidden" : "fixed",
          className
        )}
        style={{
          ...(contained ? { height: "calc(100% - 2rem)" } : {}),
          ...(bounds ? { left: bounds.left + bounds.width / 2, top: bounds.top + bounds.height / 2, maxHeight: bounds.height - 32, overflowY: "auto" } : {}),
          ...style,
        }}
        {...props}
      >
        <GettingStartedBlocker active={modal} />
        {alert && <MountSignal onChange={setMounted} />}
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className="ring-offset-background focus:ring-ring data-[state=open]:bg-accent data-[state=open]:text-muted-foreground absolute top-4 right-4 rounded-xs opacity-70 transition-opacity hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          >
            <XIcon />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
    </>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 text-center sm:text-left", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-lg leading-none font-semibold", className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
