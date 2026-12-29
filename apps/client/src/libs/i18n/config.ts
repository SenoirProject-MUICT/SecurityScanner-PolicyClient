/** The languages Zentra ships. English is the bundled default; Thai is loaded only when chosen. */
export const SUPPORTED_LANGUAGES = ['en', 'th'] as const
export type Language = (typeof SUPPORTED_LANGUAGES)[number]
export const DEFAULT_LANGUAGE: Language = 'en'

/** One JSON file per area so PRs can add keys in parallel without editing the same file. */
export const NAMESPACES = ['common', 'policies', 'reviews', 'settings', 'errors'] as const
export type Namespace = (typeof NAMESPACES)[number]
export const DEFAULT_NAMESPACE: Namespace = 'common'

export type LanguageDocument = { documentElement: { lang: string } }

export function isNamespace(value: string): value is Namespace {
  return (NAMESPACES as readonly string[]).includes(value)
}

/** Accepts `th`, `th-TH` and similar as Thai; anything else, including missing values, is English. */
export function normalizeLanguage(value: unknown): Language {
  if (typeof value !== 'string') return DEFAULT_LANGUAGE
  return value.toLowerCase().split(/[-_]/)[0] === 'th' ? 'th' : DEFAULT_LANGUAGE
}

/** Keeps `<html lang="...">` in step with the language on screen. Safe without a DOM (unit tests). */
export function syncDocumentLanguage(
  language: unknown,
  doc: LanguageDocument | undefined = typeof document === 'undefined' ? undefined : document,
): Language {
  const next = normalizeLanguage(language)
  if (doc) doc.documentElement.lang = next
  return next
}
