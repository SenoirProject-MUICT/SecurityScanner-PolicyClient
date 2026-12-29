import { useEffect, useState, type ComponentType } from 'react'
import { useTranslation } from 'react-i18next'
import { HelpArticle } from './help-article'
import { helpLocale } from './help-locale'
import { neighbours } from './help-menu'
import { cachedHelpPage, loadHelpPage, useHelpTopics, type HelpPageData } from './help-topics'

/** A Markdown page that swaps to the active language's version when the language changes. */
export function HelpPageRoute({ route }: { route: string }) {
  const { i18n } = useTranslation()
  const locale = helpLocale(i18n.language)
  const [shown, setShown] = useState<{ key: string; data: HelpPageData | null }>(() => ({
    key: `${locale}:${route}`,
    data: cachedHelpPage(route, locale) ?? null,
  }))

  useEffect(() => {
    const key = `${locale}:${route}`
    if (shown.key === key && shown.data) return
    let active = true
    loadHelpPage(route, locale).then((data) => {
      if (active) setShown({ key, data })
    }, () => {})
    return () => { active = false }
  }, [locale, route, shown.key, shown.data])

  if (!shown.data) return null
  const { page, topics } = shown.data
  return <HelpArticle key={page.file} page={page} {...neighbours(topics, route)} />
}

/** A page the app draws itself, with the title and introduction from the active language's help files. */
export function HelpAppRoute({ route, Page }: { route: string; Page: ComponentType<{ title: string; intro: string }> }) {
  const topics = useHelpTopics()
  const menuPage = topics.flatMap((topic) => topic.pages).find((page) => page.route === route)
  return <Page title={menuPage?.title ?? ''} intro={menuPage?.intro ?? ''} />
}
