import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/button'
import { BRAND } from '@/constants/brand'
import { ApiError } from '@/libs/api/client'
import { getPublicMaintenance } from '@/libs/platform/api'
import { useUpdatingStore } from '@/stores/updating-store'
import '@/components/maintenance/maintenance.css'
import './updates.css'

const POLL_MS = 2500

const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'number'])

function hasUnsavedTypedText(
  overlayEl: HTMLElement | null,
  dirtyEditors: Set<Element>,
): boolean {
  for (const field of document.body.querySelectorAll('textarea, input')) {
    if (overlayEl?.contains(field)) continue
    if (field instanceof HTMLTextAreaElement) {
      if (!field.readOnly && field.value !== field.defaultValue && field.value.trim().length > 0) return true
    } else if (field instanceof HTMLInputElement) {
      const kind = (field.type || '').toLowerCase()
      if (TEXT_INPUT_TYPES.has(kind) && !field.readOnly && field.value !== field.defaultValue && field.value.trim().length > 0) {
        return true
      }
    }
  }
  for (const editor of dirtyEditors) {
    if (document.body.contains(editor) && !overlayEl?.contains(editor) && (editor.textContent ?? '').trim().length > 0) {
      return true
    }
  }
  return false
}

export function UpdatingOverlay({
  variant,
  underlayRef,
}: {
  variant: 'overlay' | 'page'
  underlayRef: RefObject<HTMLDivElement | null>
}) {
  const unavailable = useUpdatingStore((state) => state.unavailable)
  const finishWithNotice = useUpdatingStore((state) => state.finishWithNotice)
  const markUnavailable = useUpdatingStore((state) => state.markUnavailable)
  const clear = useUpdatingStore((state) => state.clear)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const dirtyEditorsRef = useRef<Set<Element>>(new Set())
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const [checking, setChecking] = useState(false)

  // Track edits inside contenteditable editors (including inside portaled dialogs).
  useEffect(() => {
    const onInput = (event: Event) => {
      const target = event.target
      if (target instanceof HTMLElement) {
        const editable = target.closest('[contenteditable="true"]')
        if (editable && !overlayRef.current?.contains(editable)) {
          dirtyEditorsRef.current.add(editable)
        }
      }
    }
    document.body.addEventListener('input', onInput, true)
    return () => document.body.removeEventListener('input', onInput, true)
  }, [])

  // Move focus to the overlay heading and keep the underlying page & portals inert without unmounting them.
  useEffect(() => {
    if (variant !== 'overlay') {
      headingRef.current?.focus()
      return
    }
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const overlayEl = overlayRef.current
    const underlayEl = underlayRef.current
    const saved: Array<{ el: HTMLElement; hadInert: boolean; ariaHidden: string | null }> = []

    const markInert = (el: HTMLElement) => {
      saved.push({ el, hadInert: el.hasAttribute('inert'), ariaHidden: el.getAttribute('aria-hidden') })
      el.setAttribute('inert', '')
      el.setAttribute('aria-hidden', 'true')
    }

    if (underlayEl) markInert(underlayEl)
    for (const child of document.body.children) {
      if (!(child instanceof HTMLElement) || child === overlayEl || child.contains(underlayEl)) continue
      if (child.tagName === 'SCRIPT' || child.tagName === 'STYLE') continue
      markInert(child)
    }

    headingRef.current?.focus()
    return () => {
      for (const { el, hadInert, ariaHidden } of saved) {
        if (!hadInert) el.removeAttribute('inert')
        if (ariaHidden === null) el.removeAttribute('aria-hidden')
        else el.setAttribute('aria-hidden', ariaHidden)
      }
      const prev = previousFocusRef.current
      if (prev && prev.isConnected) prev.focus()
    }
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
      if (hasUnsavedTypedText(overlayRef.current, dirtyEditorsRef.current)) {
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
  }, [variant, finishWithNotice, markUnavailable, clear])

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
  if (!hasSavedNotice) return null
  return createPortal(
    <div className="updating-notice is-floating" role="status" aria-live="polite">
      <span>Zentra was updated. Save your text, then reload.</span>
      <Button type="button" size="sm" variant="outline" onClick={() => window.location.reload()}>
        Reload
      </Button>
    </div>,
    document.body,
  )
}
