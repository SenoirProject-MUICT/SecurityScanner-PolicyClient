import { getLanguage } from './language.ts'

const countFormats = new Map<string, Intl.NumberFormat>()

/** Grouped numbers in the reader's language: `1,234,567`. */
export function formatCount(value: number): string {
  const language = getLanguage()
  let formatter = countFormats.get(language)
  if (!formatter) {
    formatter = new Intl.NumberFormat(language)
    countFormats.set(language, formatter)
  }
  return formatter.format(value)
}

const separators = new Map<string, string>()
const listFormats = new Map<string, Intl.ListFormat>()

/** The decimal separator used in number inputs. */
export function decimalSeparator(): string {
  const language = getLanguage()
  const cached = separators.get(language)
  if (cached !== undefined) return cached
  const value = new Intl.NumberFormat(language).formatToParts(1.5).find((part) => part.type === 'decimal')?.value ?? '.'
  separators.set(language, value)
  return value
}

/** `A, B, or C` in the reader's language. */
export function formatDisjunction(items: string[]): string {
  const language = getLanguage()
  let formatter = listFormats.get(language)
  if (!formatter) {
    formatter = new Intl.ListFormat(language, { type: 'disjunction' })
    listFormats.set(language, formatter)
  }
  return formatter.format(items)
}
