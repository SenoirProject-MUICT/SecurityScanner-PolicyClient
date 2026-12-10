import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible"
import { cn } from "cn"

function Collapsible(props: CollapsiblePrimitive.Root.Props) {
  return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />
}

function CollapsibleTrigger(props: CollapsiblePrimitive.Trigger.Props) {
  return <CollapsiblePrimitive.Trigger data-slot="collapsible-trigger" {...props} />
}

// The panel grows from nothing to its measured height. Clipping (with room for focus rings) and
// min-h-0 are what let it be shorter than its contents, including inside a flex column.
const panelMotion = "h-(--collapsible-panel-height) min-h-0 shrink-0 overflow-clip [overflow-clip-margin:4px] transition-[height,opacity] duration-150 ease-out data-starting-style:h-0 data-starting-style:opacity-0 data-ending-style:h-0 data-ending-style:opacity-0"

function CollapsibleContent({ className, ...props }: Omit<CollapsiblePrimitive.Panel.Props, "className"> & { className?: string }) {
  return <CollapsiblePrimitive.Panel data-slot="collapsible-content" className={cn(panelMotion, className)} {...props} />
}

export { Collapsible, CollapsibleContent, CollapsibleTrigger }
