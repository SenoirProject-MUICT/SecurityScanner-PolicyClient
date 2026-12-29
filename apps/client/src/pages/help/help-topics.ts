import { useEffect, useReducer } from 'react'
import { useTranslation } from 'react-i18next'
import { helpTopics as englishTopics } from 'virtual:help-pages'
import type { HelpPage } from './help-article'
import { helpLocale, type HelpLocale } from './help-locale'
import type { HelpTopic } from './help-menu'

/** The Thai list and its pages are their own chunks, fetched only when Thai becomes active. */
let thaiTopics: HelpTopic[] | null = null
let thaiLoading: Promise<HelpTopic[]> | null = null

function loadThaiTopics(): Promise<HelpTopic[]> {
  thaiLoading ??= import('virtual:help-pages/th').then(({ helpTopics }) => {
    thaiTopics = helpTopics
    return helpTopics
  }).catch((error: unknown) => {
    thaiLoading = null
    throw error
  })
  return thaiLoading
}

export function loadHelpTopics(language: unknown): Promise<HelpTopic[]> {
  return helpLocale(language) === 'th' ? loadThaiTopics() : Promise.resolve(englishTopics)
}

/** The topics already available for a locale; English until the Thai chunk has arrived. */
export function topicsFor(locale: HelpLocale): HelpTopic[] {
  return locale === 'th' && thaiTopics ? thaiTopics : englishTopics
}

/** The topics for the active app language, loading Thai once when it is chosen. */
export function useHelpTopics(): HelpTopic[] {
  const { i18n } = useTranslation()
  const locale = helpLocale(i18n.language)
  const [, refresh] = useReducer((count: number) => count + 1, 0)

  useEffect(() => {
    if (locale !== 'th' || thaiTopics) return
    let active = true
    loadThaiTopics().then(() => { if (active) refresh() }, () => {})
    return () => { active = false }
  }, [locale])

  return topicsFor(locale)
}

export type HelpPageData = { page: HelpPage; topics: HelpTopic[] }

/** The page module and the topics it belongs to, cached per language and address. */
const pageCache = new Map<string, Promise<HelpPageData>>()
const loadedPages = new Map<string, HelpPageData>()

const pageKey = (route: string, locale: HelpLocale) => `${locale}:${route}`

/** A page already loaded for that language, if there is one. */
export function cachedHelpPage(route: string, language: unknown): HelpPageData | undefined {
  return loadedPages.get(pageKey(route, helpLocale(language)))
}

export function loadHelpPage(route: string, language: unknown): Promise<HelpPageData> {
  const locale = helpLocale(language)
  const key = pageKey(route, locale)
  let loading = pageCache.get(key)
  if (!loading) {
    loading = loadHelpTopics(locale).then(async (topics) => {
      const menuPage = topics.flatMap((topic) => topic.pages).find((page) => page.route === route)
      if (!menuPage) throw new Error(`There is no help page for ${route}.`)
      const page = (await menuPage.load()).default
      const data = { page, topics }
      loadedPages.set(key, data)
      return data
    })
    loading.catch(() => pageCache.delete(key))
    pageCache.set(key, loading)
  }
  return loading
}
