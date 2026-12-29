import { useLayoutEffect, useRef, useState, type FocusEvent, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, NavLink, Outlet, ScrollRestoration, useLocation, useNavigation, useNavigationType } from 'react-router'
import { useTheme } from 'next-themes'
import { Moon, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { buttonVariants } from '@/components/ui/button-variants'
import { BrandMark } from '@/components/brand-logo'
import { BRAND } from '@/constants/brand'
import { authService } from '@/libs/auth'
import { sectionId, topicOf } from './help-menu'
import { useHelpTopics } from './help-topics'
import { HelpLoading } from './help-states'
import { prefetchHelpPage } from './markdown-routes'
import './help.css'

/**
 * The public help site: its own header, no sidebar, no sign-in and no workspace data. It sits outside
 * the app's guards, so it opens signed out, during first-run setup and in maintenance.
 */
export function HelpShell() {
  const { t } = useTranslation()
  const location = useLocation()
  const { pathname } = location
  // Only chooses the header button. Read from this device, so nothing is requested: asking the server
  // would need it to be up, and a failed answer there signs the person out.
  const [signedIn] = useState(() => authService.hasStoredSession())
  const helpTopics = useHelpTopics()
  const topic = topicOf(helpTopics, pathname)
  const loading = useNavigation().state === 'loading'
  const section = sectionId(location.hash)

  // Pointing at a link already fetches its page.
  const prefetch = ({ target }: PointerEvent | FocusEvent) => {
    const href = (target as Element).closest('a[href]')?.getAttribute('href')
    if (href) prefetchHelpPage(href)
  }

  // A followed link hands the keyboard on: to the section it names, otherwise to the content of a new
  // page. Not on the first load, where Tab starts at the top, and not on Back.
  const main = useRef<HTMLElement>(null)
  const shown = useRef(location)
  const navigation = useNavigationType()
  // A layout effect: the keyboard moves before the scrolled page is seen, so a quick Tab leaves from the
  // new place. ScrollRestoration, a child, has scrolled by the time this runs.
  useLayoutEffect(() => {
    const last = shown.current
    if (last === location) return
    shown.current = location
    const id = navigation === 'POP' ? '' : sectionId(location.hash)
    // Without scrolling: ScrollRestoration has already put the window where it belongs.
    const heading = id ? document.getElementById(id) : null
    if (heading) heading.focus({ preventScroll: true })
    else if (last.pathname !== location.pathname) main.current?.focus({ preventScroll: true })
  }, [location, navigation])

  return <div className="help-site" onPointerOver={prefetch} onFocus={prefetch}>
    {/* React puts this in <head> and takes it out again when the help site closes. */}
    <meta name="robots" content="noindex" />
    {/* The window scrolls here: a new page starts at the top, a #section is followed and Back keeps the place. */}
    {/* It decodes the address too, and would break the page on one that cannot be decoded. */}
    {section !== null && <ScrollRestoration />}
    {/* Moves focus itself: following the address would leave a history entry that Back cannot restore. */}
    <a className="help-skip" href="#help-main" onClick={(event) => { event.preventDefault(); main.current?.focus() }}>{t('help.skip')}</a>
    <header className="help-header">
      <Link className="help-brand" to="/help"><BrandMark />{BRAND.name} <span>{t('help.brand')}</span></Link>
      {/* Links appear only where there is a choice: two or more. */}
      {helpTopics.length > 1 && <nav className="help-topics" aria-label={t('help.topicsAria')}>
        {helpTopics.map(({ slug, name, pages }) => <Link key={slug} to={pages[0].route} aria-current={slug === topic?.slug ? 'page' : undefined}>{name}</Link>)}
      </nav>}
      <div className="help-header-end">
        <ThemeButton />
        {/* A link that looks like a button: Button would announce it as one. */}
        <Link className={buttonVariants({ variant: signedIn ? 'outline' : 'default', className: 'help-action' })} to={signedIn ? '/' : '/login'}>
          {signedIn ? t('help.openApp') : t('help.signIn')}
        </Link>
      </div>
    </header>
    {topic && topic.pages.length > 1 && <nav className="help-pages" aria-label={t('help.pagesAria', { topic: topic.name })}>
      {topic.pages.map(({ route, menu }) => <NavLink key={route} to={route} end>{menu}</NavLink>)}
    </nav>}
    <main id="help-main" ref={main} className="help-main" tabIndex={-1} data-loading={loading || undefined}>
      <HelpLoading loading={loading}><Outlet /></HelpLoading>
    </main>
  </div>
}

/** Light or dark, saved in the same setting the app uses. */
function ThemeButton() {
  const { t } = useTranslation()
  const { resolvedTheme, setTheme } = useTheme()
  const next = resolvedTheme === 'dark' ? 'light' : 'dark'
  const Icon = next === 'dark' ? Moon : Sun
  return <Button type="button" className="help-action" variant="outline" aria-label={t(next === 'dark' ? 'help.themeSwitchDark' : 'help.themeSwitchLight')} onClick={() => setTheme(next)}>
    <Icon aria-hidden="true" />{t('help.themeLabel')}
  </Button>
}
