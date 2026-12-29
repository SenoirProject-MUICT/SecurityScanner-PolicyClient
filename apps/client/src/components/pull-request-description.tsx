import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useIsMobile } from '@/libs/hooks/use-mobile'

/** Long descriptions fold to 8 lines (6 on a phone) with See more / See less; short ones show no button. */
export function PullRequestDescription({ text }: { text: string }) {
  const { t } = useTranslation('reviews')
  const id = useId()
  const isMobile = useIsMobile()
  const limit = isMobile ? 132 : 176
  const content = useRef<HTMLParagraphElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const [overflowing, setOverflowing] = useState(false)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    const element = content.current
    if (!element) return
    const measure = () => setOverflowing(element.scrollHeight > limit + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [text, limit])

  if (!text.trim()) return <p className="text-sm text-muted-foreground">{t('pullRequests.description.none')}</p>
  const folded = overflowing && !expanded
  function toggle() {
    const next = !expanded
    setExpanded(next)
    // Folding moves the button up; keep it on screen so the reader does not lose their place.
    if (!next) window.requestAnimationFrame(() => button.current?.scrollIntoView({ block: 'nearest' }))
  }
  return <div className="flex flex-col items-start gap-1">
    <p id={id} ref={content} data-folded={folded || undefined} style={folded ? { maxHeight: limit, WebkitMaskImage: 'linear-gradient(#000 60%, transparent)', maskImage: 'linear-gradient(#000 60%, transparent)' } : undefined}
      className="max-w-[72ch] overflow-hidden text-[15px] leading-[22px] whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
    {overflowing && <Button ref={button} variant="ghost" size="sm" aria-expanded={expanded} aria-controls={id} className="min-h-11 sm:min-h-8" onClick={toggle}>
      {expanded ? <>{t('pullRequests.description.less')}<ChevronUp data-icon="inline-end" /></> : <>{t('pullRequests.description.more')}<ChevronDown data-icon="inline-end" /></>}
    </Button>}
  </div>
}
