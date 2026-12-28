import { expect } from './fixtures'

/** The minimum height a touch target should have on a phone, in CSS pixels. */
export const MIN_TOUCH_HEIGHT = 44
/** Layout rounding can put a 44px box a fraction under, e.g. 43.9998779296875 in Chromium. */
export const TOUCH_HEIGHT_TOLERANCE = 0.1

/** Checks a measured height meets the 44px touch target, allowing for sub-pixel rounding. */
export function expectTouchHeight(height: number, message?: string) {
  expect(height, message).toBeGreaterThanOrEqual(MIN_TOUCH_HEIGHT - TOUCH_HEIGHT_TOLERANCE)
}
