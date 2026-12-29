import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router'
import { HelpArticle } from './help-article'
import { helpLocale } from './help-locale'
import { neighbours, sectionId } from './help-menu'
import { HelpPageError } from './help-states'
import { cachedHelpPage, loadHelpPage, useHelpTopics, type HelpPageData } from './help-topics'

type Shown = { key: string; data: HelpPageData | null; failed: boolean }

/** A Markdown page that swaps to the active language's version when the language changes. */
export function HelpPageRoute({ route }: { route: string }) {
  const { i18n } = useTranslation()
  const locale = helpLocale(i18n.language)
  const key = `${locale}:${route}`
  const [shown, setShown] = useState<Shown>(() => ({
    key,
    data: cachedHelpPage(route, locale) ?? null,
    failed: false,
  }))
  const { hash } = useLocation()
  // A route that resolved lazily already ran ScrollRestoration and HelpShell before its data arrived.
  const restoreHash = useRef(shown.data === null)

  useEffect(() => {
    if (shown.key === key && (shown.data || shown.failed)) return
    let active = true
    loadHelpPage(route, locale).then(
      (data) => { if (active) setShown({ key, data, failed: false }) },
      () => { if (active) setShown({ key, data: null, failed: true }) },
    )
    return () => { active = false }
  }, [locale, route, key, shown.key, shown.data, shown.failed])

  useLayoutEffect(() => {
    if (!shown.data || shown.key !== key || !restoreHash.current) return
    restoreHash.current = false
    const id = sectionId(hash)
    const heading = id ? document.getElementById(id) : null
    if (!heading) return
    heading.scrollIntoView()
    heading.focus({ preventScroll: true })
  }, [shown, key, hash])

  if (shown.failed && shown.key === key) return <HelpPageError />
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
