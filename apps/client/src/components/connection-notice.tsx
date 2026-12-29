import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, LockOpen } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { CopyTextField } from '@/components/ui/copy-text-field'
import { ADDRESS_COMMAND, isUnencryptedPage } from '@/libs/platform/connection'

export function ConnectionNotice({ before }: { before: 'code' | 'owner' | 'sign-in' }) {
  const { t } = useTranslation()
  if (!isUnencryptedPage()) return null
  return <Collapsible role="note" className="grid grid-cols-[16px_minmax(0,1fr)] gap-x-2 text-[13.5px] leading-normal">
    <LockOpen aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-[var(--warning-text)]" />
    <div className="min-w-0 flex-1">
      <strong className="block font-semibold text-[var(--warning-text)]">{t('auth.connection.notEncrypted')}</strong>
      <p className="mt-px text-pretty text-[var(--text-secondary)]">{before === 'code'
        ? t('auth.connection.codeWarning')
        : t('auth.connection.warning')}</p>
      <ConnectionHelpTrigger>{t('auth.connection.whatYouCanDo')}</ConnectionHelpTrigger>
      <CollapsibleContent className="py-1 text-[var(--text-secondary)]">
        {before === 'sign-in' ? <ul className="list-disc space-y-1 pl-4">
          <li>{t('auth.connection.tip1')}</li>
          <li>{t('auth.connection.tip2')}</li>
          <li>{t('auth.connection.tip3')}</li>
        </ul> : <div className="grid gap-2">
          <p>{t('auth.connection.encryptFirst')}</p>
          <CopyTextField label="command" value={ADDRESS_COMMAND} />
          <p>{t('auth.connection.thenOpen')}</p>
        </div>}
      </CollapsibleContent>
    </div>
  </Collapsible>
}

export function ConnectionHelpTrigger({ children }: { children: ReactNode }) {
  return <CollapsibleTrigger className="group mt-0.5 inline-flex min-h-11 items-center gap-[5px] text-[13px] font-medium text-[var(--text-primary)] underline decoration-[var(--border-control)] underline-offset-3 sm:min-h-[30px]">
    {children} <ChevronDown aria-hidden="true" className="size-3.5 group-aria-expanded:rotate-180" />
  </CollapsibleTrigger>
}
