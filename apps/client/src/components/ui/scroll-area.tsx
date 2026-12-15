import type { Ref } from "react"
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area"
import { cn } from "cn"

type ScrollAreaProps = ScrollAreaPrimitive.Root.Props & {
  /** Class for the scrolling element itself (padding, layout of the content). */
  viewportClassName?: string
  viewportRef?: Ref<HTMLDivElement>
  viewportProps?: Omit<ScrollAreaPrimitive.Viewport.Props, "className" | "children" | "ref">
  /** Which scrollbars to draw. The viewport scrolls on both axes either way. */
  orientation?: "vertical" | "horizontal" | "both"
}

function ScrollArea({
  className,
  children,
  viewportClassName,
  viewportRef,
  viewportProps,
  orientation = "vertical",
  ...props
}: ScrollAreaProps) {
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("relative flex min-h-0 min-w-0 flex-col", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        ref={viewportRef}
        data-slot="scroll-area-viewport"
        className={cn(
          "min-h-0 w-full flex-1 rounded-[inherit] overscroll-contain outline-none",
          viewportClassName
        )}
        // Base UI makes a scrollable viewport a Tab stop. Every region here holds its own focusable
        // content, and a focusable scroller would take the click focus and change where Tab continues
        // from, so it is left without a tabindex (browsers still scroll it with the keys).
        tabIndex={undefined}
        {...viewportProps}
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      {orientation !== "horizontal" && <ScrollBar orientation="vertical" />}
      {orientation !== "vertical" && <ScrollBar orientation="horizontal" />}
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  )
}

function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: ScrollAreaPrimitive.Scrollbar.Props) {
  return (
    <ScrollAreaPrimitive.Scrollbar
      data-slot="scroll-area-scrollbar"
      data-orientation={orientation}
      orientation={orientation}
      className={cn(
        // Inset from every edge so the thumb never touches a border or a rounded corner.
        // Base UI positions the track absolutely, so showing it never shifts the content; the
        // inset is padding because it writes its offsets inline.
        "group/scrollbar z-10 flex touch-none select-none data-[orientation=horizontal]:h-3 data-[orientation=horizontal]:flex-col data-[orientation=horizontal]:px-2 data-[orientation=horizontal]:pt-[2px] data-[orientation=horizontal]:pb-1 data-[orientation=vertical]:w-3 data-[orientation=vertical]:py-2 data-[orientation=vertical]:pr-1 data-[orientation=vertical]:pl-[2px]",
        className
      )}
      {...props}
    >
      <ScrollAreaPrimitive.Thumb
        data-slot="scroll-area-thumb"
        className="relative flex-1 rounded-full bg-(--scroll-thumb) transition-colors duration-150 hover:bg-(--scroll-thumb-active) motion-reduce:transition-none group-data-hovering/scrollbar:bg-(--scroll-thumb-active) group-data-scrolling/scrollbar:bg-(--scroll-thumb-active)"
      />
    </ScrollAreaPrimitive.Scrollbar>
  )
}

export { ScrollArea, ScrollBar }
