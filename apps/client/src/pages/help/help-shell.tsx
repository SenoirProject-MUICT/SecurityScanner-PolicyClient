import { useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router'
import { useTheme } from 'next-themes'
import { Moon, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { buttonVariants } from '@/components/ui/button-variants'
import { BrandMark } from '@/components/brand-logo'
import { BRAND } from '@/constants/brand'
import { authService } from '@/libs/auth'
import { HELP_TOPICS } from './help-topics'
import './help.css'

/**
 * The public help site: its own header, no sidebar, no sign-in and no workspace data. It sits outside
 * the app's guards, so it opens signed out, during first-run setup and in maintenance.
 */
export function HelpShell() {
  const { pathname } = useLocation()
  // Only chooses the header button. Read from this device, so nothing is requested: asking the server
  // would need it to be up, and a failed answer there signs the person out.
  const [signedIn] = useState(() => authService.hasStoredSession())
  const topic = HELP_TOPICS.find(({ path }) => pathname === path || pathname.startsWith(`${path}/`))

  return <div className="help-site">
    {/* React puts this in <head> and takes it out again when the help site closes. */}
    <meta name="robots" content="noindex" />
    <a className="help-skip" href="#help-main">Skip to content</a>
    <header className="help-header">
      <Link className="help-brand" to="/help"><BrandMark />{BRAND.name} <span>Help</span></Link>
      {/* Links appear only where there is a choice: two or more. */}
      {HELP_TOPICS.length > 1 && <nav className="help-topics" aria-label="Topics">
        {HELP_TOPICS.map(({ label, path }) => <NavLink key={path} to={path}>{label}</NavLink>)}
      </nav>}
      <div className="help-header-end">
        <ThemeButton />
        {/* A link that looks like a button: Button would announce it as one. */}
        <Link className={buttonVariants({ variant: signedIn ? 'outline' : 'default', className: 'help-action' })} to={signedIn ? '/' : '/login'}>
          {signedIn ? 'Open app' : 'Sign in'}
        </Link>
      </div>
    </header>
    {topic && topic.pages.length > 1 && <nav className="help-pages" aria-label={`${topic.label} pages`}>
      {topic.pages.map(({ label, to }) => <NavLink key={to} to={to} end>{label}</NavLink>)}
    </nav>}
    <main id="help-main" className="help-main" tabIndex={-1}>
      <Outlet />
    </main>
  </div>
}

/** Light or dark, saved in the same setting the app uses. */
function ThemeButton() {
  const { resolvedTheme, setTheme } = useTheme()
  const next = resolvedTheme === 'dark' ? 'light' : 'dark'
  const Icon = next === 'dark' ? Moon : Sun
  return <Button type="button" className="help-action" variant="outline" aria-label={`Theme: switch to ${next}`} onClick={() => setTheme(next)}>
    <Icon aria-hidden="true" />Theme
  </Button>
}
