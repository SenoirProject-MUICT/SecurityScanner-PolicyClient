type Point = { x: number; y: number; time: number }
type Drag = { start: Point; height: number; samples: Point[]; active: boolean }

const grabHandle = '[data-slot="sheet-grab-handle"], [data-sheet-grab]'
const interactive = 'button, a[href], label, input, select, textarea, [contenteditable], [role="combobox"], [role="button"], [role="slider"]'
const slop = 8
const velocityWindow = 100

function hasScrolled(target: Element, popup: HTMLElement) {
  for (let element: Element | null = target; element && popup.contains(element); element = element.parentElement) {
    if (element.scrollTop > 0 && /^(auto|scroll|overlay)$/.test(getComputedStyle(element).overflowY)) return true
  }
  return false
}

export function listenForSheetSwipe(popup: HTMLElement, close: () => void) {
  const listeners = new AbortController()
  const { signal } = listeners
  let drag: Drag | undefined
  let pointer: number | undefined
  let finger: number | undefined

  function start(target: EventTarget | null, point: Point) {
    if (!(target instanceof Element) || target.closest('[data-slot="sheet-content"]') !== popup) return false
    if (!popup.hasAttribute('data-open') || target.closest(interactive) || target.closest('[data-sheet-legacy-swipe], [data-sheet-swipe-ignore]')) return false
    if (!target.closest(grabHandle) && hasScrolled(target, popup)) return false
    drag = { start: point, height: popup.offsetHeight, samples: [point], active: false }
    return true
  }

  function move(point: Point, event: Event) {
    if (!drag) return
    const distance = point.y - drag.start.y
    if (!drag.active) {
      const horizontal = Math.abs(point.x - drag.start.x)
      if (Math.max(horizontal, Math.abs(distance)) < slop) return
      if (distance < slop || horizontal >= distance || !event.cancelable) {
        drag = undefined
        return
      }
      drag.active = true
      popup.setAttribute('data-sheet-dragging', '')
    }

    event.preventDefault()
    drag.samples = drag.samples.filter((sample) => point.time - sample.time <= velocityWindow)
    drag.samples.push(point)
    popup.style.setProperty('--sheet-drag-y', `${Math.max(0, distance)}px`)
  }

  function finish(point?: Point) {
    const state = drag
    drag = undefined
    popup.removeAttribute('data-sheet-dragging')
    popup.style.removeProperty('--sheet-drag-y')
    if (!state?.active || !point || !popup.hasAttribute('data-open')) return

    const distance = point.y - state.start.y
    const recent = state.samples.find((sample) => point.time - sample.time <= velocityWindow && sample.time < point.time)
    const velocity = recent ? (point.y - recent.y) / (point.time - recent.time) : 0
    if (distance > state.height * 0.25 || (distance >= slop && velocity > 0.4)) close()
  }

  const point = (position: PointerEvent | Touch, time: number): Point =>
    ({ x: position.clientX, y: position.clientY, time })

  popup.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch' || !event.isPrimary || event.button !== 0 || drag) return
    if (!(event.target instanceof Element) || !event.target.closest(grabHandle)) return
    if (!start(event.target, point(event, event.timeStamp))) return
    pointer = event.pointerId
    popup.setPointerCapture(pointer)
  }, { signal })
  popup.addEventListener('pointermove', (event) => {
    if (event.pointerId === pointer) move(point(event, event.timeStamp), event)
  }, { signal })
  popup.addEventListener('pointerup', (event) => {
    if (event.pointerId !== pointer) return
    pointer = undefined
    finish(point(event, event.timeStamp))
  }, { signal })
  popup.addEventListener('lostpointercapture', (event) => {
    if (event.pointerId !== pointer) return
    pointer = undefined
    finish()
  }, { signal })

  // A non-passive move lets the browser keep native scrolling unless a downward
  // gesture starts at the top. Pointer Events alone yield the gesture to scrolling.
  popup.addEventListener('touchstart', (event) => {
    if (event.touches.length !== 1) {
      finger = undefined
      finish()
      return
    }
    if (drag) return
    const touch = event.changedTouches[0]
    if (start(event.target, point(touch, event.timeStamp))) finger = touch.identifier
  }, { passive: true, signal })
  popup.addEventListener('touchmove', (event) => {
    const touch = Array.from(event.changedTouches).find((contact) => contact.identifier === finger)
    if (touch) move(point(touch, event.timeStamp), event)
  }, { passive: false, signal })
  popup.addEventListener('touchend', (event) => {
    const touch = Array.from(event.changedTouches).find((contact) => contact.identifier === finger)
    if (!touch) return
    finger = undefined
    finish(point(touch, event.timeStamp))
  }, { signal })
  popup.addEventListener('touchcancel', () => {
    finger = undefined
    finish()
  }, { signal })

  return () => {
    listeners.abort()
    finish()
  }
}
