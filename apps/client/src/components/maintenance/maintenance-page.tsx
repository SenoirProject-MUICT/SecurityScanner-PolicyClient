import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { BRAND } from '@/constants/brand'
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
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }).format(date)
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
  // Our preview link passes both fields, including an empty return time when it was cleared.
  // Direct links without a draft still preview the saved page.
  const needsSaved = message === null || backAt === null
  const saved = usePlatformMaintenance(needsSaved)
  if (needsSaved && saved.isPending) return <PreviewStatus label="Loading maintenance preview…" />
  if (needsSaved && saved.isError) return <PreviewStatus retry={() => void saved.refetch()} />
  const formattedBack = formatBackAt(backAt ?? saved.data?.backAt ?? null)

  return (
    <MaintenanceLayout preview footer={<span>Close this tab to return to settings.</span>}>
      <MaintenanceCopy message={(message ?? saved.data?.message) || DEFAULT_MAINTENANCE_MESSAGE} formattedBack={formattedBack} />
      <p className="mp-preview-caption">This is a preview. Maintenance settings haven’t changed.</p>
    </MaintenanceLayout>
  )
}

function PreviewStatus({ label = 'Checking access…', retry }: { label?: string; retry?: () => void }) {
  return (
    <MaintenanceLayout preview>
      <h1>Maintenance preview</h1>
      {retry ? (
        <>
          <p className="mp-msg" role="alert">Couldn’t load the preview. Check your connection and try again.</p>
          <Button type="button" className="mp-check" onClick={retry}>Try again</Button>
        </>
      ) : <p className="mp-msg" role="status">{label}</p>}
    </MaintenanceLayout>
  )
}

function LiveMaintenancePage({ standalone }: { standalone: boolean }) {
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
    <MaintenanceLayout footer={<>Platform owner? <Link to="/login" onClick={() => clear()}>Sign in</Link></>}>
      <MaintenanceCopy message={message || storeMessage || DEFAULT_MAINTENANCE_MESSAGE} formattedBack={formatBackAt(backAt ?? storeBackAt)} />
      <p className="mp-auto" role="status">
        {checking
            ? 'Checking…'
            : `This page checks every 30 seconds and reloads when ${BRAND.name} is back.`}
      </p>
      <Button type="button" className="mp-check" disabled={checking} onClick={() => void checkStatus(true)}>
        Check again
      </Button>
    </MaintenanceLayout>
  )
}

function MaintenanceCopy({ message, formattedBack }: { message: string; formattedBack: string | null }) {
  return (
    <>
      <h1>{BRAND.name} is down for maintenance</h1>
      <p className="mp-msg">{message}</p>
      {formattedBack && <p className="mp-when">Expected back around {formattedBack}.</p>}
    </>
  )
}

function MaintenanceLayout({ children, footer, preview = false }: { children: ReactNode; footer?: ReactNode; preview?: boolean }) {
  useEffect(() => {
    const previousTitle = document.title
    document.title = `${preview ? 'Maintenance preview' : 'Down for maintenance'} · ${BRAND.name}`
    return () => { document.title = previousTitle }
  }, [preview])

  return (
    <div className="mp-page">
      <div className="mp-wordmark">
        {BRAND.name}
        {preview && <span className="mp-preview-note">Preview</span>}
      </div>
      <main className="mp-main">{children}</main>
      {footer && <footer className="mp-footer">{footer}</footer>}
    </div>
  )
}
