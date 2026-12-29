import { createRoot } from 'react-dom/client'
import '@/libs/i18n'
import { BrowserRouter, useSearchParams } from 'react-router'
import { ThemeProvider } from 'next-themes'
import './harness.css'
import '../../../../apps/client/src/App.css'
import '../../../../apps/client/src/sidebar.css'
import '../../../../apps/client/src/layout.css'
import '../../../../apps/client/src/focus.css'
import { DateRangeControl } from '@/components/date-range-control'
import { useDateRangeParams } from '@/libs/dates/use-date-range-params'

const initialTheme = new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light'
document.documentElement.classList.toggle('dark', initialTheme === 'dark')

function HarnessPage() {
  const [params] = useSearchParams()
  const minDay = params.get('minDay') || undefined
  const { selection, resolved, setSelection } = useDateRangeParams({ minDay })

  return (
    <main
      style={{
        minHeight: '100svh',
        padding: '28px 24px',
        background: 'var(--surface-panel)',
        color: 'var(--text-primary)',
      }}
    >
      <header
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          maxWidth: 1120,
          margin: '0 auto 24px',
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: 24, fontWeight: 600 }}>Date control</h1>
          <p style={{ margin: '4px 0 0', fontSize: 14, color: 'var(--text-muted)' }}>
            Shared date control for charts.
          </p>
        </div>
        <DateRangeControl value={selection} onChange={setSelection} minDay={minDay} />
      </header>

      <section
        aria-label="Resolved dates"
        style={{
          maxWidth: 1120,
          margin: '0 auto',
          padding: 16,
          background: 'var(--surface-subtle)',
          border: '1px solid var(--border-default)',
          borderRadius: 12,
          fontSize: 13,
          display: 'grid',
          gap: 6,
        }}
      >
        <div data-testid="selection">{JSON.stringify(selection)}</div>
        <div data-testid="range">{resolved.range}</div>
        <div data-testid="from">{resolved.from}</div>
        <div data-testid="to">{resolved.to}</div>
        <div data-testid="effective-from">{resolved.effectiveFrom}</div>
        <div data-testid="days">{String(resolved.days)}</div>
        <div data-testid="cut">{String(resolved.cut)}</div>
        <div data-testid="none">{String(resolved.none)}</div>
        <div data-testid="previous">{resolved.previous ? `${resolved.previous.from}..${resolved.previous.to}` : 'none'}</div>
        <div data-testid="bounds">{`${resolved.bounds.from}..${resolved.bounds.to}`}</div>
        <div data-testid="label">{resolved.label}</div>
        <div data-testid="sub">{resolved.sub}</div>
        <div data-testid="when">{resolved.when}</div>
        <div data-testid="bucket">{resolved.bucket}</div>
        <div data-testid="zone">{resolved.zone}</div>
      </section>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(
  <ThemeProvider attribute="class" defaultTheme={initialTheme} forcedTheme={initialTheme} storageKey={`date-range-harness-${initialTheme}`} enableSystem={false} scriptProps={{ type: 'application/json' }}>
    <BrowserRouter>
      <HarnessPage />
    </BrowserRouter>
  </ThemeProvider>,
)
