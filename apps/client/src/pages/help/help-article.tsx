import { useEffect, type ComponentProps } from 'react'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import { Link } from 'react-router'
import { toJsxRuntime, type Components } from 'hast-util-to-jsx-runtime'
import { apiBaseUrl } from '@/libs/api/config'
import { fillPage, type PageNode } from './fill-page'
import { HelpChoice, HelpChoices } from './help-choices'
import { HelpAddress, HelpCode, HelpExplained } from './help-code'
import { HelpHeading, HelpToc } from './help-heading'
import { HelpNote } from './help-note'
import './help-article.css'

/** A page as help-pages-plugin.ts builds it. */
export type HelpPage = { title: string; file: string; tree: PageNode; assets: string[] }

const EDIT_URL = 'https://github.com/SenoirProject-MUICT/SecurityScanner-PolicyClient/edit/main/'

/** A link to another help page stays inside the app. */
function HelpAnchor({ href = '', ...props }: ComponentProps<'a'>) {
  return href.startsWith('/help') ? <Link to={href} {...props} /> : <a href={href} {...props} />
}

// The element names the build step writes, and what draws each of them.
const components = {
  a: HelpAnchor,
  'help-address': HelpAddress,
  'help-choice': HelpChoice,
  'help-choices': HelpChoices,
  'help-code': HelpCode,
  'help-explained': HelpExplained,
  'help-heading': HelpHeading,
  'help-note': HelpNote,
  'help-toc': HelpToc,
} as unknown as Partial<Components>

export function HelpArticle({ page }: { page: HelpPage }) {
  // Pages are written with an example address. A configured relative API address is relative to this site.
  const server = new URL(apiBaseUrl, window.location.origin).href.replace(/\/$/, '').replace(/\/api\/v1$/, '')
  const tree = fillPage(page.tree, server, page.assets) as Parameters<typeof toJsxRuntime>[0]

  // The page arrives after the address does, so a link to a section is followed once it is drawn.
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1))
    if (id) document.getElementById(id)?.scrollIntoView()
  }, [page])

  return <article className="help-article">
    {toJsxRuntime(tree, { Fragment, jsx, jsxs, components })}
    <footer className="afoot">
      <p>Something wrong or missing? <a href={EDIT_URL + page.file} rel="noreferrer">Edit this page on GitHub</a></p>
    </footer>
  </article>
}
