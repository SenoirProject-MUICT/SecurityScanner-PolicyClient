import { normalizeLanguage } from '../../libs/i18n/config.ts'

/** The languages the help pages are written in: English from docs/help, Thai from docs/help-th. */
export type HelpLocale = 'en' | 'th'

/** Help pages follow the app language: Thai only when Thai is active, English for anything else. */
export function helpLocale(language: unknown): HelpLocale {
  return normalizeLanguage(language)
}

/** Sections other screens link to, by the heading address each language's page gives them. */
const SECTION_IDS = {
  'what-comes-back': { en: 'what-comes-back', th: 'สิ่งที่ได้กลับมา' },
  'get-a-key': { en: 'get-a-key', th: 'สร้าง-api-key' },
} as const

export type HelpSection = keyof typeof SECTION_IDS

/** The address of a help section in the language on screen, so the heading it names exists. */
export function helpSectionHref(route: string, section: HelpSection, language: unknown): string {
  return `${route}#${SECTION_IDS[section][helpLocale(language)]}`
}
