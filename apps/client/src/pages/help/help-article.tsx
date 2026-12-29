import type { ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import { Link } from 'react-router'
import { toJsxRuntime, type Components } from 'hast-util-to-jsx-runtime'
import { ArrowLeft, ArrowRight } from 'lucide-react'
import { fillPage, type PageNode } from './fill-page'
import { HelpChoice, HelpChoices } from './help-choices'
import { HelpAddress, HelpCode, HelpExplained } from './help-code'
import { HelpHeading, HelpToc } from './help-heading'
import type { HelpMenuPage } from './help-menu'
import { HelpNote } from './help-note'
import { serverAddress } from './server-address'
import './help-article.css'

/** A page as help-pages-plugin.ts builds it. */
export type HelpPage = { title: string; file: string; tree: PageNode; assets: string[] }

const EDIT_URL = 'https://github.com/SenoirProject-MUICT/SecurityScanner-PolicyClient/edit/main/'

/**
 * A link to another help page, or to a section of this one, goes through the router. A plain “#” link
 * makes a history entry with no key of its own, so Back would restore the wrong scroll position.
 */
function HelpAnchor({ href = '', ...props }: ComponentProps<'a'>) {
  return href.startsWith('/help') || href.startsWith('#') ? <Link to={href} {...props} /> : <a href={href} {...props} />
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

type Props = { page: HelpPage; previous?: HelpMenuPage; next?: HelpMenuPage }

export function HelpArticle({ page, previous, next }: Props) {
  const { t } = useTranslation()
  const tree = fillPage(page.tree, serverAddress(), page.assets) as Parameters<typeof toJsxRuntime>[0]

  return <article className="help-article">
    {toJsxRuntime(tree, { Fragment, jsx, jsxs, components })}
    <footer className="afoot">
      {(previous || next) && <nav className="steps" aria-label={t('help.previousAndNext')}>
        {previous && <Link to={previous.route} aria-label={t('help.previousPage', { name: previous.menu })}><ArrowLeft aria-hidden="true" />{previous.menu}</Link>}
        {next && <Link className="next" to={next.route} aria-label={t('help.nextPage', { name: next.menu })}>{next.menu}<ArrowRight aria-hidden="true" /></Link>}
      </nav>}
      <p>{t('help.somethingWrong')} <a href={EDIT_URL + page.file} rel="noreferrer">{t('help.editOnGithub')}</a></p>
    </footer>
  </article>
}
