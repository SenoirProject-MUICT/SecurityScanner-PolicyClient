import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { BRAND } from '@/constants/brand'
import { formatTime } from '@/libs/format'
import { platformService } from '@/libs/platform'
import { usePlatformMaintenance, usePlatformRole } from '@/libs/platform/hooks'
import { useAuth } from '@/stores/auth-store'
import { DEFAULT_MAINTENANCE_MESSAGE, useMaintenanceStore } from '@/stores/maintenance-store'
import './maintenance.css'

const POLL_MS = 30_000

function formatBackAt(iso: string | null): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return formatTime(date)
}

export function MaintenancePage({ standalone = false }: { standalone?: boolean }) {
  const [searchParams] = useSearchParams()
  if (standalone && searchParams.get('preview') === '1') {
    return <OwnerPreview message={searchParams.get('message')} backAt={searchParams.get('backAt')} />
  }
  return <LiveMaintenancePage standalone={standalone} />
}

function OwnerPreview({ message, backAt }: { message: string | null; backAt: string | null }) {
  const { user, isLoading: authLoading } = useAuth()
  const role = usePlatformRole(!authLoading)

  // A disabled role query reports that it isn’t loading until auth has supplied a user.
  // Do not start live checks (which can redirect) until both checks are settled.
  if (authLoading || (user && !role.isFetched)) return <PreviewStatus />
  if (user && role.isError) return <PreviewStatus retry={() => void role.refetch()} />
  if (!user || !role.isPlatformOwner) return <LiveMaintenancePage standalone />
  return <PreviewContent message={message} backAt={backAt} />
}

function PreviewContent({ message, backAt }: { message: string | null; backAt: string | null }) {
  const { t } = useTranslation()
  // Our preview link passes both fields, including an empty return time when it was cleared.
  // Direct links without a draft still preview the saved page.
  const needsSaved = message === null || backAt === null
  const saved = usePlatformMaintenance(needsSaved)
  if (needsSaved && saved.isPending) return <PreviewStatus label={t('maintenance.previewLoading')} />
  if (needsSaved && saved.isError) return <PreviewStatus retry={() => void saved.refetch()} />
  const formattedBack = formatBackAt(backAt ?? saved.data?.backAt ?? null)

  return (
    <MaintenanceLayout preview footer={<span>{t('maintenance.closeTab')}</span>}>
      <MaintenanceCopy message={(message ?? saved.data?.message) || t('maintenance.defaultMessage')} formattedBack={formattedBack} />
      <p className="mp-preview-caption">{t('maintenance.previewCaption')}</p>
    </MaintenanceLayout>
  )
}

function PreviewStatus({ label, retry }: { label?: string; retry?: () => void }) {
  const { t } = useTranslation()
  return (
    <MaintenanceLayout preview>
      <h1>{t('maintenance.previewTitle')}</h1>
      {retry ? (
        <>
          <p className="mp-msg" role="alert">{t('maintenance.previewError')}</p>
          <Button type="button" className="mp-check" onClick={retry}>{t('maintenance.tryAgain')}</Button>
        </>
      ) : <p className="mp-msg" role="status">{label ?? t('maintenance.checkingAccess')}</p>}
    </MaintenanceLayout>
  )
}

function LiveMaintenancePage({ standalone }: { standalone: boolean }) {
  const { t } = useTranslation()
  const navigate = useNavigate()

  const storeMessage = useMaintenanceStore((state) => state.message)
  const storeBackAt = useMaintenanceStore((state) => state.backAt)
  const activate = useMaintenanceStore((state) => state.activate)
  const clear = useMaintenanceStore((state) => state.clear)

  const [checking, setChecking] = useState(false)
  const [message, setMessage] = useState(storeMessage)
  const [backAt, setBackAt] = useState<string | null>(storeBackAt)

  const checkStatus = useCallback(async (showChecking = false) => {
    if (showChecking) setChecking(true)
    try {
      const status = await platformService.getPublicMaintenance()
      if (!status.enabled) {
        clear()
        if (standalone) navigate('/', { replace: true })
      } else {
        setMessage(status.message || DEFAULT_MAINTENANCE_MESSAGE)
        setBackAt(status.backAt ?? null)
        activate({ message: status.message, backAt: status.backAt })
      }
    } catch {
      // Stay on the maintenance page until the server confirms maintenance has ended.
    } finally {
      if (showChecking) setChecking(false)
    }
  }, [clear, standalone, navigate, activate])

  useEffect(() => {
    if (!standalone) return
    let active = true
    void platformService.getPublicMaintenance().then((status) => {
      if (!active) return
      if (!status.enabled) {
        clear()
        if (standalone) navigate('/', { replace: true })
      } else {
        setMessage(status.message || DEFAULT_MAINTENANCE_MESSAGE)
        setBackAt(status.backAt ?? null)
        activate({ message: status.message, backAt: status.backAt })
      }
    }).catch(() => {
      // Keep showing the maintenance page until a check confirms maintenance ended.
    })
    return () => { active = false }
  }, [standalone, clear, navigate, activate])

  useEffect(() => {
    const timer = window.setInterval(() => {
      void checkStatus(true)
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [checkStatus])

  return (
    <MaintenanceLayout footer={<>{t('maintenance.ownerQuestion')} <Link to="/login" onClick={() => clear()}>{t('maintenance.signIn')}</Link></>}>
      <MaintenanceCopy message={message || storeMessage || DEFAULT_MAINTENANCE_MESSAGE} formattedBack={formatBackAt(backAt ?? storeBackAt)} />
      <p className="mp-auto" role="status">
        {checking
            ? t('maintenance.checking')
            : t('maintenance.autoNote', { name: BRAND.name })}
      </p>
      <Button type="button" className="mp-check" disabled={checking} onClick={() => void checkStatus(true)}>
        {t('maintenance.checkAgain')}
      </Button>
    </MaintenanceLayout>
  )
}

function MaintenanceCopy({ message, formattedBack }: { message: string; formattedBack: string | null }) {
  const { t } = useTranslation()
  const text = message === DEFAULT_MAINTENANCE_MESSAGE ? t('maintenance.defaultMessage') : message
  return (
    <>
      <h1>{t('maintenance.downTitle', { name: BRAND.name })}</h1>
      <p className="mp-msg">{text}</p>
      {formattedBack && <p className="mp-when">{t('maintenance.backAround', { time: formattedBack })}</p>}
    </>
  )
}

function MaintenanceLayout({ children, footer, preview = false }: { children: ReactNode; footer?: ReactNode; preview?: boolean }) {
  const { t } = useTranslation()
  useEffect(() => {
    const previousTitle = document.title
    document.title = `${preview ? t('maintenance.previewTitle') : t('maintenance.downForTitle')} · ${BRAND.name}`
    return () => { document.title = previousTitle }
  }, [preview, t])

  return (
    <div className="mp-page">
      <div className="mp-wordmark">
        {BRAND.name}
        {preview && <span className="mp-preview-note">{t('maintenance.preview')}</span>}
      </div>
      <main className="mp-main">{children}</main>
      {footer && <footer className="mp-footer">{footer}</footer>}
    </div>
  )
}
