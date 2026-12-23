import type { RouteObject } from 'react-router'
import { helpPages } from 'virtual:help-pages'

/** One route under /help for each Markdown page. The page and what draws it are fetched together. */
export const markdownRoutes: RouteObject[] = helpPages.map(({ route, load }) => ({
  path: route.slice('/help/'.length),
  lazy: async () => {
    const [{ HelpArticle }, { default: page }] = await Promise.all([import('./help-article'), load()])
    // Keyed by file, so one page's chosen tab and open folds never carry over to another.
    return { element: <HelpArticle key={page.file} page={page} /> }
  },
}))
