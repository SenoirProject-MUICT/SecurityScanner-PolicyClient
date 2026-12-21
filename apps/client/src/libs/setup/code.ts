/** The same 31 characters the server issues: no 0, 1, I, L or O. */
export const SETUP_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 16
const LOOK_ALIKES = /[01ILOil]/

/** Letters and digits only, upper case, never longer than a code. */
export function normalizeSetupCode(value: string) {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH)
}

/** XXXX-XXXX-XXXX-XXXX as far as the value goes. */
export function formatSetupCode(normalized: string) {
  return normalized.match(/.{1,4}/g)?.join('-') ?? ''
}

/** What to keep from pasted text: the first code-shaped run (so a whole terminal line works), else the text itself. */
export function extractSetupCode(pasted: string) {
  const found = pasted.match(/[A-Z2-9]{4}(?:[-\s]?[A-Z2-9]{4}){3}/i)
  return formatSetupCode(normalizeSetupCode(found ? found[0] : pasted))
}

export function hasLookAlike(raw: string) {
  return LOOK_ALIKES.test(raw)
}

export function isCompleteSetupCode(formatted: string) {
  return normalizeSetupCode(formatted).length === CODE_LENGTH
}
