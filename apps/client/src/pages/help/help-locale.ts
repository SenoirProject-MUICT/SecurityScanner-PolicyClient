import { normalizeLanguage } from '../../libs/i18n/config.ts'

/** The languages the help pages are written in: English from docs/help, Thai from docs/help-th. */
export type HelpLocale = 'en' | 'th'

/** Help pages follow the app language: Thai only when Thai is active, English for anything else. */
export function helpLocale(language: unknown): HelpLocale {
  return normalizeLanguage(language)
}
