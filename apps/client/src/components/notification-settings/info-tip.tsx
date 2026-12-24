import { useId, useState, type ReactNode } from 'react'
import { Info } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'

/**
 * A small "About …" button. Hover and keyboard focus open the tooltip; a tap opens it too (a phone has no hover),
 * and Escape or a tap elsewhere closes it.
 */
export function InfoTip({ name, children }: { /** The full accessible name, such as "About App notifications". */ name: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const descriptionId = useId()
  return <TooltipProvider delay={200}>
    <Tooltip open={open} onOpenChange={(next, details) => {
      // A tap presses the trigger; that must open the tooltip (a phone has no hover), not close it again.
      if (!next && details?.reason === 'trigger-press') return
      setOpen(next)
    }}>
      <TooltipTrigger render={<button type="button" className="nfs-tip" aria-label={name} aria-describedby={descriptionId} onClick={() => setOpen(true)} />}>
        <Info aria-hidden="true" strokeWidth={1.75} />
      </TooltipTrigger>
      {/* Screen readers get the explanation on focus whether or not the visual tooltip opened. */}
      <span id={descriptionId} className="settings-visually-hidden">{children}</span>
      <TooltipContent role="tooltip" side="top" className="nfs-tip-content">{children}</TooltipContent>
    </Tooltip>
  </TooltipProvider>
}
