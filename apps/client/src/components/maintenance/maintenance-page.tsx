import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { BRAND } from '@/constants/brand'
import { platformService } from '@/libs/platform'
import { useIsPlatformOwner, usePlatformMaintenance } from '@/libs/platform/hooks'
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
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const previewRequested = standalone && searchParams.get('preview') === '1'
  const { isPlatformOwner, isLoading: ownerLoading } = useIsPlatformOwner()
  const isPreview = previewRequested && isPlatformOwner
  const ownerMaintenance = usePlatformMaintenance(isPreview)

  const storeMessage = useMaintenanceStore((state) => state.message)
  const storeBackAt = useMaintenanceStore((state) => state.backAt)
  const activate = useMaintenanceStore((state) => state.activate)
  const clear = useMaintenanceStore((state) => state.clear)

  const [checking, setChecking] = useState(false)
  const [message, setMessage] = useState(storeMessage)
  const [backAt, setBackAt] = useState<string | null>(storeBackAt)

  useEffect(() => {
    const previousTitle = document.title
    document.title = `Down for maintenance · ${BRAND.name}`
    return () => {
      document.title = previousTitle
    }
  }, [])

  const checkStatus = useCallback(async (showChecking = false) => {
    if (isPreview) return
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
  }, [isPreview, clear, standalone, navigate, activate])

  // Non-owners hitting /maintenance?preview=1 or direct /maintenance visits load live status or return to the app.
  useEffect(() => {
    const needsInitialCheck =
      (previewRequested && !ownerLoading && !isPlatformOwner) ||
      (standalone && !previewRequested)
    if (!needsInitialCheck) return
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
  }, [previewRequested, ownerLoading, isPlatformOwner, standalone, clear, navigate, activate])

  // Poll every 30 seconds while visible (skipped in owner preview mode).
  useEffect(() => {
    if (isPreview) return
    const timer = window.setInterval(() => {
      void checkStatus(true)
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [isPreview, checkStatus])

  const previewDraftMessage = isPreview ? searchParams.get('message') : null
  const previewDraftBackAt = isPreview ? searchParams.get('backAt') : null
  const shownMessage = isPreview
    ? previewDraftMessage || ownerMaintenance.data?.message || DEFAULT_MAINTENANCE_MESSAGE
    : message || storeMessage || DEFAULT_MAINTENANCE_MESSAGE
  const shownBackAt = isPreview
    ? previewDraftBackAt ?? ownerMaintenance.data?.backAt ?? null
    : backAt ?? storeBackAt
  const formattedBack = formatBackAt(shownBackAt)

  return (
    <div className="mp-page">
      <div className="mp-wordmark">
        {BRAND.name}
        {isPreview && <span className="mp-preview-note">Preview</span>}
      </div>
      <main className="mp-main">
        <h1>{BRAND.name} is down for maintenance</h1>
        <p className="mp-msg">{shownMessage}</p>
        {formattedBack && <p className="mp-when">Expected back around {formattedBack}.</p>}
        <p className="mp-auto" role="status">
          {checking
            ? 'Checking…'
            : `This page checks every 30 seconds and reloads when ${BRAND.name} is back.`}
        </p>
        <Button
          type="button"
          className="mp-check"
          disabled={checking}
          onClick={() => void checkStatus(true)}
        >
          Check again
        </Button>
      </main>
      <footer className="mp-footer">
        Platform owner?{' '}
        <Link to="/login" onClick={() => clear()}>
          Sign in
        </Link>
      </footer>
    </div>
  )
}
