import { useEffect, useImperativeHandle, useRef, useState, type Ref, type RefObject } from "react"
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area"
import { cn } from "cn"

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [contenteditable="true"], [tabindex]:not([tabindex="-1"])'

/**
 * Whether the scroller needs a Tab stop of its own. Chrome makes a scroller without focusable
 * content focusable by itself; Firefox and Safari do not, so a keyboard user could never reach it.
 * With focusable content inside, a stop of its own would only add a step (and take the click focus,
 * moving where Tab continues from), so none is added then.
 */
function useNeedsTabStop(viewportRef: RefObject<HTMLElement | null>) {
  const [needed, setNeeded] = useState(false)
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const check = () => setNeeded(
      (viewport.scrollHeight > viewport.clientHeight || viewport.scrollWidth > viewport.clientWidth) && !viewport.querySelector(FOCUSABLE)
    )
    check()
    const mutations = new MutationObserver(check)
    mutations.observe(viewport, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "tabindex", "href", "hidden"] })
    const sizes = new ResizeObserver(check)
    sizes.observe(viewport)
    return () => { mutations.disconnect(); sizes.disconnect() }
  }, [viewportRef])
  return needed
}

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
  const viewportElement = useRef<HTMLDivElement>(null)
  useImperativeHandle(viewportRef, () => viewportElement.current as HTMLDivElement)
  const needsTabStop = useNeedsTabStop(viewportElement)
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("relative flex min-h-0 min-w-0 flex-col", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        ref={viewportElement}
        data-slot="scroll-area-viewport"
        className={cn(
          "min-h-0 w-full flex-1 rounded-[inherit] overscroll-contain outline-none",
          viewportClassName
        )}
        // Base UI makes every scrollable viewport a Tab stop; only keep it where nothing inside is.
        tabIndex={needsTabStop ? 0 : undefined}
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
