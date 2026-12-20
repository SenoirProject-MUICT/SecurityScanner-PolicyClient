import { useEffect } from 'react'
import { Plus } from 'lucide-react'
import { StateNotice, StateView, type StateViewKind, type StateViewSize } from '@/components/state-view/state-view'
import { WaitingIllustration } from '@/components/illustrations/waiting-illustration'

const noop = () => {}

const KIND_EXAMPLES: Record<StateViewKind, {
  title: string
  description: string
  action?: { label: string; icon?: typeof Plus; onClick: () => void }
  secondaryAction?: { label: string; onClick: () => void }
}> = {
  empty: {
    title: 'Write your first policy',
    description: 'A policy is a rule in plain words. Once it’s on, every pull request in this workspace is checked against it.',
    action: { label: 'New policy', icon: Plus, onClick: noop },
    secondaryAction: { label: 'Use a starter policy', onClick: noop },
  },
  'no-results': {
    title: 'No policies match “sqli”',
    description: 'Nothing in Drafts has that word. Try another word, or look in all policies.',
    action: { label: 'Search all policies', onClick: noop },
    secondaryAction: { label: 'Clear the search', onClick: noop },
  },
  error: {
    title: 'We couldn’t load your policies',
    description: 'The server didn’t answer. Check your connection, then try again.',
    action: { label: 'Try again', onClick: noop },
  },
  'not-found': {
    title: 'We can’t find this policy',
    description: 'It may have been deleted, or it’s in a workspace you’re not part of.',
    action: { label: 'Back to policies', onClick: noop },
  },
  'no-access': {
    title: 'You don’t have access to this page',
    description: 'Ask a workspace owner to update your role if you need to view this.',
    action: { label: 'Back to policies', onClick: noop },
  },
  done: {
    title: 'You’re all caught up',
    description: 'Nothing is waiting for your approval, and nothing ends in the next 14 days.',
    secondaryAction: { label: 'See all policies', onClick: noop },
  },
  offline: {
    title: 'You’re offline',
    description: 'Reconnect to load the latest policies for this workspace.',
    action: { label: 'Try again', onClick: noop },
  },
}

const ALL_KINDS = Object.keys(KIND_EXAMPLES) as StateViewKind[]

function StateViewShowcase() {
  const params = new URLSearchParams(window.location.search)
  const view = params.get('view') ?? 'all'
  const theme = params.get('theme')
  const kindParam = (params.get('kind') as StateViewKind | null) ?? 'empty'
  const sizeParam = (params.get('size') as StateViewSize | null) ?? 'page'

  useEffect(() => {
    if (theme === 'dark') document.documentElement.classList.add('dark')
    if (theme === 'light') document.documentElement.classList.remove('dark')
  }, [theme])

  if (view === 'single') {
    const example = KIND_EXAMPLES[kindParam] ?? KIND_EXAMPLES.empty
    return (
      <main style={{ minHeight: '100svh', display: 'grid', placeItems: 'center', padding: 24, background: 'var(--surface-canvas)' }}>
        <StateView
          data-testid={`state-view-${kindParam}`}
          kind={kindParam}
          size={sizeParam}
          title={example.title}
          description={example.description}
          action={example.action}
          secondaryAction={example.secondaryAction}
        />
      </main>
    )
  }

  if (view === 'waiting') {
    return (
      <main style={{ minHeight: '100svh', display: 'grid', placeItems: 'center', padding: 24, background: 'var(--surface-canvas)' }}>
        <StateView
          data-testid="state-view-waiting"
          kind="empty"
          illustration={<WaitingIllustration />}
          title="No policies yet"
          description="Security admins and the owner add policies. You’ll see them here as soon as they do."
        />
      </main>
    )
  }

  if (view === 'sizes') {
    return (
      <main style={{ minHeight: '100svh', padding: 24, background: 'var(--surface-canvas)', display: 'grid', gap: 32, maxWidth: 960, marginInline: 'auto' }}>
        <section>
          <h1 style={{ fontSize: 14, color: 'var(--text-muted)', margin: '0 0 12px', fontWeight: 500 }}>Section size</h1>
          <div style={{ background: 'var(--surface-panel)', border: '1px solid var(--border-default)', borderRadius: 12 }}>
            <StateView
              data-testid="state-view-section"
              kind="done"
              size="section"
              title="No history yet"
              description="Changes to this policy will appear here as they happen."
              secondaryAction={{ label: 'Learn more', onClick: noop }}
            />
          </div>
        </section>
        <section>
          <h2 style={{ fontSize: 14, color: 'var(--text-muted)', margin: '0 0 12px', fontWeight: 500 }}>Inline size</h2>
          <div style={{ background: 'var(--surface-panel)', border: '1px solid var(--border-default)', borderRadius: 12, padding: 16 }}>
            <StateView
              data-testid="state-view-inline"
              kind="no-results"
              size="inline"
              title="No labels match “sec”"
              secondaryAction={{ label: 'Clear', onClick: noop }}
            />
          </div>
        </section>
      </main>
    )
  }

  if (view === 'notices') {
    return (
      <main style={{ minHeight: '100svh', padding: 24, background: 'var(--surface-canvas)', display: 'grid', gap: 18, alignContent: 'start', maxWidth: 720, marginInline: 'auto' }}>
        <h1 style={{ fontSize: 14, color: 'var(--text-muted)', margin: 0, fontWeight: 500 }}>Notices</h1>
        <StateNotice
          data-testid="state-notice-error"
          kind="error"
          message="Couldn’t refresh. You’re seeing the list from 14:02."
          action={{ label: 'Try again', onClick: noop }}
        />
        <StateNotice
          data-testid="state-notice-offline"
          kind="offline"
          message="You’re offline. This is the last version we loaded. Approve, Edit and Delete are paused until you reconnect."
        />
      </main>
    )
  }

  if (view === 'disabled') {
    return (
      <main style={{ minHeight: '100svh', display: 'grid', placeItems: 'center', padding: 24, background: 'var(--surface-canvas)' }}>
        <StateView
          data-testid="state-view-disabled"
          kind="not-found"
          title="We can’t find this policy"
          description="It may have been removed."
          action={{ label: 'Back to policies', href: '/policies', disabled: true }}
          secondaryAction={{ label: 'View help', href: '/help', disabled: true }}
        />
      </main>
    )
  }

  return (
    <main style={{ minHeight: '100svh', padding: '32px 24px', background: 'var(--surface-canvas)', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 28, maxWidth: 1180, marginInline: 'auto' }}>
      <header>
        <h1 style={{ fontSize: 20, fontWeight: 600, margin: 0, color: 'var(--text-primary)' }}>StateView</h1>
        <p style={{ margin: '4px 0 0', fontSize: 14, color: 'var(--text-secondary)' }}>Page, section, inline and notice states.</p>
      </header>

      <section style={{ display: 'grid', gap: 14 }}>
        <StateNotice
          data-testid="state-notice-error"
          kind="error"
          message="Couldn’t refresh. You’re seeing the list from 14:02."
          action={{ label: 'Try again', onClick: noop }}
        />
        <StateNotice
          data-testid="state-notice-offline"
          kind="offline"
          message="You’re offline. This is the last version we loaded. Approve, Edit and Delete are paused until you reconnect."
        />
      </section>

      <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: 20, minWidth: 0 }}>
        {ALL_KINDS.map((kind) => {
          const example = KIND_EXAMPLES[kind]
          return (
            <div key={kind} style={{ background: 'var(--surface-panel)', border: '1px solid var(--border-default)', borderRadius: 12 }}>
              <StateView
                data-testid={`state-view-${kind}`}
                kind={kind}
                size="page"
                title={example.title}
                description={example.description}
                action={example.action}
                secondaryAction={example.secondaryAction}
              />
            </div>
          )
        })}
        <div style={{ background: 'var(--surface-panel)', border: '1px solid var(--border-default)', borderRadius: 12 }}>
          <StateView
            data-testid="state-view-waiting"
            kind="empty"
            illustration={<WaitingIllustration />}
            title="No policies yet"
            description="Security admins and the owner add policies. You’ll see them here as soon as they do."
          />
        </div>
      </section>

      <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap: 20, minWidth: 0 }}>
        <div style={{ background: 'var(--surface-panel)', border: '1px solid var(--border-default)', borderRadius: 12 }}>
          <StateView
            data-testid="state-view-section"
            kind="done"
            size="section"
            title="No history yet"
            description="Changes to this policy will appear here as they happen."
            secondaryAction={{ label: 'Learn more', onClick: noop }}
          />
        </div>
        <div style={{ background: 'var(--surface-panel)', border: '1px solid var(--border-default)', borderRadius: 12, padding: 20, display: 'grid', alignContent: 'center' }}>
          <StateView
            data-testid="state-view-inline"
            kind="no-results"
            size="inline"
            title="No labels match “sec”"
            secondaryAction={{ label: 'Clear', onClick: noop }}
          />
        </div>
      </section>
    </main>
  )
}

export const StateViewStoryPage = StateViewShowcase
