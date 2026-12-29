/** The one place the client reads its display language. Follows `<html lang>` (kept by i18next). */
export function getLanguage(): string {
  if (typeof document === 'undefined') return 'en'
  return document.documentElement.lang.toLowerCase().startsWith('th') ? 'th' : 'en'
}

/** Intl locale for a language. English keeps its date-order variant where a caller asks for one. */
export function formatLocale(region: 'US' | 'GB' = 'US'): string {
  const language = getLanguage()
  return language === 'en' ? `en-${region}` : language
}
