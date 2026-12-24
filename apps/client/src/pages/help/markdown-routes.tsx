import type { ComponentType } from 'react'
import type { RouteObject } from 'react-router'
import { helpTopics } from 'virtual:help-pages'
import { neighbours } from './help-menu'

const helpPages = helpTopics.flatMap((topic) => topic.pages)

/** The page and what draws it, fetched together. */
const fetchPage = (load: (typeof helpPages)[number]['load']) => Promise.all([import('./help-article'), load()])

/** The pages whose Markdown file says `app: true` only holds their place in the menu: the app draws them. */
const appPages: Record<string, () => Promise<ComponentType<{ title: string; intro: string }>>> = {
  '/help/api/try': () => import('./try-it').then(({ TryItPage }) => TryItPage),
}

/** Starts fetching the page at an address before it is opened. A failure shows when it is. */
export function prefetchHelpPage(href: string) {
  const page = helpPages.find(({ route }) => route === href.split(/[?#]/)[0])
  if (page) void (appPages[page.route]?.() ?? fetchPage(page.load)).catch(() => {})
}

/** One route under /help for each Markdown page. */
export const markdownRoutes: RouteObject[] = helpPages.map(({ route, title, intro, load }) => ({
  path: route.slice('/help/'.length),
  lazy: async () => {
    const appPage = appPages[route]
    if (appPage) {
      const Page = await appPage()
      return { element: <Page title={title} intro={intro} /> }
    }
    const [{ HelpArticle }, { default: page }] = await fetchPage(load)
    // Keyed by file, so one page's chosen tab and open folds never carry over to another.
    return { element: <HelpArticle key={page.file} page={page} {...neighbours(helpTopics, route)} /> }
  },
}))
