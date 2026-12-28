import { getLanguage } from './language.ts'

const collators = new Map<string, Intl.Collator>()

function collator(options: Intl.CollatorOptions): Intl.Collator {
  const language = getLanguage()
  const key = `${language}|${JSON.stringify(options)}`
  let value = collators.get(key)
  if (!value) {
    value = new Intl.Collator(language, options)
    collators.set(key, value)
  }
  return value
}

/** People-facing names: case-insensitive, with numbers in natural order. */
export function compareNames(a: string, b: string): number {
  return collator({ numeric: true, sensitivity: 'base' }).compare(a, b)
}

/** Identifiers, timestamps and date keys: keeps the old `localeCompare` order. */
export function compareText(a: string, b: string): number {
  return collator({}).compare(a, b)
}
