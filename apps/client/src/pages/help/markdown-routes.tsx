import type { ComponentType } from 'react'
import type { RouteObject } from 'react-router'
import { helpTopics } from 'virtual:help-pages'
import { getLanguage } from '@/libs/i18n'
import { helpLocale } from './help-locale'
import { loadHelpPage, loadHelpTopics } from './help-topics'

const helpPages = helpTopics.flatMap((topic) => topic.pages)
const hasHelpPage = (route: string) => helpPages.some((page) => page.route === route)

/** The pages whose Markdown file says `app: true` only holds their place in the menu: the app draws them. */
const appPages: Record<string, () => Promise<ComponentType<{ title: string; intro: string }>>> = {
  '/help/api/try': () => import('./try-it').then(({ TryItPage }) => TryItPage),
}

/** Starts fetching the page at an address before it is opened. A failure shows when it is. */
export function prefetchHelpPage(href: string) {
  const route = href.split(/[?#]/)[0]
  if (!hasHelpPage(route)) return
  const language = helpLocale(getLanguage())
  const appPage = appPages[route]
  void Promise.all([
    import('./help-route'),
    appPage ? appPage() : loadHelpPage(route, language),
    loadHelpTopics(language),
  ]).catch(() => {})
}

/** One route under /help for each Markdown page; the page itself follows the active language. */
export const markdownRoutes: RouteObject[] = helpPages.map(({ route }) => ({
  path: route.slice('/help/'.length),
  lazy: async () => {
    const language = helpLocale(getLanguage())
    const appPage = appPages[route]
    if (appPage) {
      const [Page, { HelpAppRoute }] = await Promise.all([appPage(), import('./help-route'), loadHelpTopics(language)])
      return { element: <HelpAppRoute key={route} route={route} Page={Page} /> }
    }
    const [{ HelpPageRoute }] = await Promise.all([import('./help-route'), loadHelpPage(route, language)])
    return { element: <HelpPageRoute key={route} route={route} /> }
  },
}))
