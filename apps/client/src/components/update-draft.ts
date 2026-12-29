const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'number'])

export function isEditableField(el: Element): boolean {
  if (el instanceof HTMLTextAreaElement) return !el.readOnly
  if (el instanceof HTMLInputElement) return !el.readOnly && TEXT_INPUT_TYPES.has((el.type || '').toLowerCase())
  return el.closest('[contenteditable="true"]') !== null
}

function fieldHasText(el: Element): boolean {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    return el.value.trim().length > 0
  }
  return (el.textContent ?? '').trim().length > 0
}

/**
 * Checks currently mounted editable fields outside `overlayEl` using a WeakSet so detached
 * dialogs/editors are never strongly retained in memory.
 */
export function hasUnsavedTypedText(
  overlayEl: HTMLElement | null,
  dirtyElements: WeakSet<Element>,
): boolean {
  for (const el of document.body.querySelectorAll('textarea, input, [contenteditable="true"]')) {
    if (overlayEl?.contains(el)) continue
    if (dirtyElements.has(el) && fieldHasText(el)) return true
    if (el instanceof HTMLTextAreaElement) {
      if (!el.readOnly && el.value !== el.defaultValue && el.value.trim().length > 0) return true
    } else if (el instanceof HTMLInputElement) {
      const kind = (el.type || '').toLowerCase()
      if (TEXT_INPUT_TYPES.has(kind) && !el.readOnly && el.value !== el.defaultValue && el.value.trim().length > 0) {
        return true
      }
    }
  }
  return false
}

/**
 * Marks the app underlay and sibling body portals inert/aria-hidden while an overlay is open,
 * restoring their original attributes and the previously focused element on unmount.
 */
export function applyInertUnderlay(
  overlayEl: HTMLElement | null,
  underlayEl: HTMLElement | null,
): () => void {
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const saved: Array<{ el: HTMLElement; hadInert: boolean; ariaHidden: string | null }> = []

  const markInert = (el: HTMLElement) => {
    saved.push({ el, hadInert: el.hasAttribute('inert'), ariaHidden: el.getAttribute('aria-hidden') })
    el.setAttribute('inert', '')
    el.setAttribute('aria-hidden', 'true')
  }

  if (underlayEl) markInert(underlayEl)
  for (const child of document.body.children) {
    if (!(child instanceof HTMLElement) || child === overlayEl || (underlayEl && child.contains(underlayEl))) continue
    if (child.tagName === 'SCRIPT' || child.tagName === 'STYLE') continue
    markInert(child)
  }

  return () => {
    for (const { el, hadInert, ariaHidden } of saved) {
      if (!hadInert) el.removeAttribute('inert')
      if (ariaHidden === null) el.removeAttribute('aria-hidden')
      else el.setAttribute('aria-hidden', ariaHidden)
    }
    if (previousFocus && previousFocus.isConnected) previousFocus.focus()
  }
}
