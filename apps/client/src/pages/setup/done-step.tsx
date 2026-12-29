import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'

export function DoneStep({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  return <>
    <header className="setup-head"><h1 ref={heading} tabIndex={-1}>{t('setup.done.title')}</h1><p>{t('setup.done.lede')}</p></header>
    <p className="setup-private"><b>{t('setup.done.privateTitle')}</b>{t('setup.done.privateBody')}</p>
    <Button type="button" className="setup-btn primary block" onClick={onOpen}>{t('setup.done.open')}</Button>
  </>
}
