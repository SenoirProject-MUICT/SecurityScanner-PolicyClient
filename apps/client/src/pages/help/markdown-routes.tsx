import type { RouteObject } from 'react-router'
import { helpTopics } from 'virtual:help-pages'
import { neighbours } from './help-menu'

const helpPages = helpTopics.flatMap((topic) => topic.pages)

/** The page and what draws it, fetched together. */
const fetchPage = (load: (typeof helpPages)[number]['load']) => Promise.all([import('./help-article'), load()])

/** Starts fetching the page at an address before it is opened. A failure shows when it is. */
export function prefetchHelpPage(href: string) {
  const page = helpPages.find(({ route }) => route === href.split('#')[0])
  if (page) void fetchPage(page.load).catch(() => {})
}

/** One route under /help for each Markdown page. */
export const markdownRoutes: RouteObject[] = helpPages.map(({ route, load }) => ({
  path: route.slice('/help/'.length),
  lazy: async () => {
    const [{ HelpArticle }, { default: page }] = await fetchPage(load)
    // Keyed by file, so one page's chosen tab and open folds never carry over to another.
    return { element: <HelpArticle key={page.file} page={page} {...neighbours(helpTopics, route)} /> }
  },
}))
