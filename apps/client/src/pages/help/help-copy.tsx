import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { CopyButton } from '@/components/ui/copy-button'

export function HelpCopy({ content, label, selects, selectionLabel = 'code' }: { content: string; label: string; selects: RefObject<HTMLElement | null>; selectionLabel?: string }) {
  const { t } = useTranslation()
  return <CopyButton className="copy" variant="ghost" size="sm" content={content} aria-label={t('help.copyLabel', { label })}
    selectTarget={selects} selectionLabel={selectionLabel} copiedLabel={t('help.copied')} hintClassName="copynote">{t('help.copy')}</CopyButton>
}
