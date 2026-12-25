import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { PolicyLabelDot } from '@/components/policy-label-badge'
import { POLICY_STARTERS, type PolicyStarter } from '@/constants/policy-starters'
import './starter-policy-picker.css'

export function StarterPolicyPicker({
  open,
  onOpenChange,
  onSelect,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (starter: PolicyStarter) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="starter-picker-dialog" overlayClassName="policy-dialog-overlay">
        <DialogHeader className="starter-picker-header">
          <DialogTitle>Use a starter policy</DialogTitle>
          <DialogDescription>
            Choose a template to pre-fill a draft. Nothing is saved until you review and save it.
          </DialogDescription>
        </DialogHeader>
        <ScrollArea className="starter-picker-scroll" viewportClassName="starter-picker-viewport">
          <ul className="starter-picker-list" aria-label="Starter policy templates">
            {POLICY_STARTERS.map((starter) => (
              <li key={starter.id}>
                <button
                  type="button"
                  className="starter-picker-item"
                  onClick={() => onSelect(starter)}
                >
                  <span className="starter-picker-copy">
                    <span className="starter-picker-title">{starter.name}</span>
                    <span className="starter-picker-summary">{starter.summary}</span>
                    <span className="starter-picker-meta">
                      <span className="library-labels">
                        {starter.labels.map((label) => (
                          <PolicyLabelDot label={label} key={label} />
                        ))}
                      </span>
                      <span className="starter-picker-draft">Draft</span>
                    </span>
                  </span>
                  <ChevronRight className="starter-picker-chevron" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </ScrollArea>
        <DialogFooter className="starter-picker-footer">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
