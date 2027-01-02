import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { KeyHint } from "@/components/ui/command"
import { usePopupBackStep } from "@/lib/use-back-steps"
import { XIcon } from "lucide-react"

function Dialog(props: Omit<DialogPrimitive.Root.Props, "actionsRef">) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} {...usePopupBackStep(props)} />
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-overlay duration-150 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className
      )}
      {...props}
    />
  )
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  flush = false,
  overlayClassName,
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean
  /** Classes for the backdrop behind the dialog, e.g. a heavier dim. */
  overlayClassName?: string
  /**
   * Edge to edge, like the branch picker: no padding, so DialogField rows run across the dialog. The header and
   * footer bring their own padding.
   */
  flush?: boolean
}) {
  return (
    <DialogPortal>
      <DialogOverlay className={overlayClassName} />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        data-flush={flush ? "" : undefined}
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid grid-cols-[minmax(0,1fr)] max-h-[calc(100dvh-4rem)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-x-hidden overflow-y-auto overscroll-contain rounded-(--radius-card) bg-surface p-5 text-sm text-body shadow-(--shadow-lg) ring-1 ring-hairline duration-150 ease-out outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-open:slide-in-from-bottom-2 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          flush && "gap-0 overflow-hidden p-0",
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            render={
              <Button
                variant="ghost"
                className="absolute top-4.5 right-4 text-muted-ink hover:text-ink"
                size="icon-xs"
              />
            }
          >
            <XIcon
            />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        "flex flex-col gap-0.5 in-data-flush:px-5 in-data-flush:pt-5",
        className
      )}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  keys,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
  /** Key hints on the left, e.g. [['↵', 'Create'], ['esc', 'Close']]. */
  keys?: [key: React.ReactNode, label: React.ReactNode][]
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "sticky -bottom-5 -mx-5 -mb-5 flex flex-col-reverse gap-2 border-t border-hairline-soft bg-surface-card px-4 py-2.5 sm:flex-row sm:items-center sm:justify-end in-data-flush:static in-data-flush:m-0",
        className
      )}
      {...props}
    >
      {keys && (
        <span className="mr-auto hidden gap-3.5 type-caption text-muted-soft sm:flex">
          {keys.map(([k, label], i) => (
            <KeyHint key={i} k={k}>
              {label}
            </KeyHint>
          ))}
        </span>
      )}
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close render={<Button variant="outline" />}>
          Close
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "pr-8 type-body-strong text-ink",
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "type-small text-muted-ink text-pretty *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-ink",
        className
      )}
      {...props}
    />
  )
}

/** A borderless field across a flush dialog, like the picker's search row: an icon, then the input. */
function DialogField({
  icon,
  className,
  ...props
}: React.ComponentProps<"input"> & { icon?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2.5 border-y border-hairline-soft px-5 text-muted-soft [&_svg]:size-3.75 [&_svg]:shrink-0">
      {icon}
      <input
        dir="auto"
        spellCheck={false}
        autoComplete="off"
        className={cn(
          "h-11 min-w-0 flex-1 bg-transparent type-body text-ink outline-hidden placeholder:text-muted-soft",
          className
        )}
        {...props}
      />
    </div>
  )
}

export {
  Dialog,
  DialogField,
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
