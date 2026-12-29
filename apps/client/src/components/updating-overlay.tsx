import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/button'
import { BRAND } from '@/constants/brand'
import { ApiError } from '@/libs/api/client'
import { getPublicMaintenance } from '@/libs/platform/api'
import { useUpdatingStore } from '@/stores/updating-store'
import { applyInertUnderlay, hasUnsavedTypedText } from './update-draft'
import '@/components/maintenance/maintenance.css'
import './updates.css'

const POLL_MS = 2500

export function UpdatingOverlay({
  variant,
  underlayRef,
  dirtyElementsRef,
}: {
  variant: 'overlay' | 'page'
  underlayRef: RefObject<HTMLDivElement | null>
  dirtyElementsRef: RefObject<WeakSet<Element>>
}) {
  const unavailable = useUpdatingStore((state) => state.unavailable)
  const finishWithNotice = useUpdatingStore((state) => state.finishWithNotice)
  const markUnavailable = useUpdatingStore((state) => state.markUnavailable)
  const clear = useUpdatingStore((state) => state.clear)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const [checking, setChecking] = useState(false)

  // Move focus to the overlay heading and keep the underlying page & portals inert without unmounting them.
  useEffect(() => {
    if (variant !== 'overlay') {
      headingRef.current?.focus()
      return
    }
    const restore = applyInertUnderlay(overlayRef.current, underlayRef.current)
    headingRef.current?.focus()
    return restore
  }, [variant, underlayRef, unavailable])

  const checkReady = useCallback(async (manual = false) => {
    if (manual) setChecking(true)
    try {
      await getPublicMaintenance()
      if (variant === 'page') {
        clear()
        window.location.reload()
        return
      }
      if (hasUnsavedTypedText(overlayRef.current, dirtyElementsRef.current)) {
        finishWithNotice()
      } else {
        window.location.reload()
      }
    } catch (error) {
      if (error instanceof ApiError && error.reason === 'updating' && error.body?.state === 'rollback-failed') {
        markUnavailable(error.message)
      }
    } finally {
      if (manual) setChecking(false)
    }
  }, [variant, dirtyElementsRef, finishWithNotice, markUnavailable, clear])

  useEffect(() => {
    if (unavailable) return
    let stopped = false
    let timer = 0
    async function poll() {
      await checkReady(false)
      if (!stopped) timer = window.setTimeout(() => void poll(), POLL_MS)
    }
    timer = window.setTimeout(() => void poll(), POLL_MS)
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [checkReady, unavailable])

  const titleId = variant === 'overlay' ? 'updating-overlay-title' : 'updating-page-title'
  const title = unavailable ? 'Zentra isn’t available right now.' : 'Zentra is updating'
  const body = unavailable
    ? 'Ask the person who runs Zentra at your company.'
    : 'It will be back in a few minutes. This page continues by itself.'

  if (variant === 'page') {
    return (
      <div className="mp-page">
        <div className="mp-wordmark">{BRAND.name}</div>
        <main className="mp-main" aria-labelledby={titleId}>
          <h1 id={titleId} ref={headingRef} tabIndex={-1}>{title}</h1>
          <p className="mp-msg" role="status">{body}</p>
          {unavailable && (
            <Button type="button" className="mp-check" disabled={checking} onClick={() => void checkReady(true)}>
              {checking ? 'Checking…' : 'Try again'}
            </Button>
          )}
        </main>
      </div>
    )
  }

  return createPortal(
    <div
      ref={overlayRef}
      className="updating-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
    >
      <div className="updating-panel">
        <h2 id={titleId} ref={headingRef} tabIndex={-1}>
          {!unavailable && <span className="updating-dot" aria-hidden="true" />}
          {title}
        </h2>
        <p role="status">{body}</p>
        {unavailable && (
          <div className="updating-actions">
            <Button type="button" variant="outline" disabled={checking} onClick={() => void checkReady(true)}>
              {checking ? 'Checking…' : 'Try again'}
            </Button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

export function UpdatedNoticeBar() {
  const hasSavedNotice = useUpdatingStore((state) => state.hasSavedNotice)
  const noticeMessage = useUpdatingStore((state) => state.noticeMessage)
  const reloadUrl = useUpdatingStore((state) => state.reloadUrl)
  if (!hasSavedNotice) return null
  return createPortal(
    <div className="updating-notice is-floating" role="status" aria-live="polite">
      <span>{noticeMessage}</span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => (reloadUrl ? window.location.assign(reloadUrl) : window.location.reload())}
      >
        Reload
      </Button>
    </div>,
    document.body,
  )
}
