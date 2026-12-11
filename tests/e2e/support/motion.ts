import type { Page } from '@playwright/test'
import { expect } from './fixtures'

export type Motion = { name: string; ms: number; /** What the element held as the motion began. */ text: string }

/**
 * Records the CSS animations and transitions that matching elements start. A popup is gone by the
 * time its exit has finished, so this listens for them instead of looking afterwards.
 */
export async function recordMotion(page: Page, selector: string) {
  await page.evaluate((selector) => {
    const logs = ((window as unknown as { motionLogs?: Record<string, Motion[]> }).motionLogs ??= {})
    const log: Motion[] = (logs[selector] = [])
    const record = (event: Event) => {
      const element = event.target as Element
      if (!element.matches?.(selector)) return
      const { animationName, propertyName, pseudoElement } = event as AnimationEvent & TransitionEvent
      const name = animationName || propertyName
      const running = element.getAnimations({ subtree: true }).find((animation) => {
        const effect = animation.effect as KeyframeEffect
        const own = (animation as CSSAnimation).animationName ?? (animation as CSSTransition).transitionProperty
        return own === name && effect.target === element && (effect.pseudoElement ?? '') === pseudoElement
      })
      // A busy machine can finish a short animation before this handler runs, and getAnimations()
      // then leaves it out. Read the declared duration instead of reporting 0.
      const declared = (): number => {
        const style = getComputedStyle(element, pseudoElement || null)
        const pick = (list: string, index: number) => {
          const values = list.split(',').map((value) => value.trim())
          return values[index % values.length] ?? '0s'
        }
        if (animationName) {
          const index = style.animationName.split(',').map((value) => value.trim()).indexOf(animationName)
          return Number.parseFloat(pick(style.animationDuration, Math.max(0, index))) * 1000
        }
        const properties = style.transitionProperty.split(',').map((value) => value.trim())
        let index = properties.indexOf(propertyName)
        if (index < 0) index = properties.indexOf('all')
        return Number.parseFloat(pick(style.transitionDuration, index < 0 ? 0 : index)) * 1000
      }
      const measured = Number(running?.effect?.getTiming().duration ?? 0)
      const ms = running && Number.isFinite(measured) ? measured : declared()
      log.push({ name, ms: Number.isFinite(ms) ? ms : 0, text: element.textContent ?? '' })
    }
    document.addEventListener('animationstart', record, true)
    document.addEventListener('transitionrun', record, true)
  }, selector)

  const read = () => page.evaluate((selector) => (window as unknown as { motionLogs: Record<string, Motion[]> }).motionLogs[selector].splice(0), selector)
  const seen: Motion[] = []
  return {
    /** Waits until each named animation or transition has started, then forgets what it saw. */
    async expectStarted(...names: string[]) {
      seen.length = 0
      await expect.poll(async () => {
        seen.push(...(await read()))
        const started = new Set(seen.map((motion) => motion.name))
        return names.filter((name) => !started.has(name))
      }, { message: `motion on ${selector}`, timeout: 5000 }).toEqual([])
      return [...seen]
    },
  }
}

/** Short enough to feel immediate, long enough to be seen. */
export function expectSubtle(motions: Motion[], names: string[]) {
  for (const { name, ms } of motions.filter((motion) => names.includes(motion.name))) {
    expect(ms, name).toBeGreaterThanOrEqual(80)
    expect(ms, name).toBeLessThanOrEqual(200)
  }
}
