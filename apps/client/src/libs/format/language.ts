/** The one place the client reads its display language. English until the language picker lands (KAN-66). */
export function getLanguage(): string {
  return 'en'
}

/** Intl locale for a language. English keeps its date-order variant where a caller asks for one. */
export function formatLocale(region: 'US' | 'GB' = 'US'): string {
  const language = getLanguage()
  return language === 'en' ? `en-${region}` : language
}
