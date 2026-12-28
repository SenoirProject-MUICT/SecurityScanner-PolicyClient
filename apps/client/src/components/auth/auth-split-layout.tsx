import type { CSSProperties, ReactNode } from 'react'
import { Check } from 'lucide-react'
import { BrandLogo } from '@/components/brand-logo'
import { BRAND } from '@/constants/brand'

export function AuthSplitLayout({
  children,
  footer = 'By continuing, you agree to use generated policy drafts as a starting point for review.',
}: {
  children: ReactNode
  footer?: string
}) {
  return (
    <main className="login-page">
      <section className="login-story">
        <a className="wordmark" href="/" aria-label={`${BRAND.name} home`}><BrandLogo inverse /></a>
        <div className="login-story-content">
          <p className="login-signature">{BRAND.name} <span>·</span> policy intelligence</p>
          <h1>
            Clear policies.<br />
            <span className="sr-only">Confident decisions.</span>
            <span className="login-rolling-words" aria-hidden="true">
              <span>
                {['Confident decisions.', 'Better decisions.', 'Clearer teamwork.'].map((phrase, index) => (
                  <span key={phrase} style={{ '--roll-delay': `${-index * 3}s` } as CSSProperties}>{phrase}</span>
                ))}
              </span>
            </span>
          </h1>
          <p>One calm place to write, manage, and understand the policies that guide your team.</p>
          <div className="login-points">
            <span><Check size={14} /> Know what your policies cover</span>
            <span><Check size={14} /> Keep ownership and dates clear</span>
            <span><Check size={14} /> Draft a starting point in seconds</span>
          </div>
        </div>
        <span className="login-story-footer">A little more clarity, every day.</span>
      </section>
      <section className="login-form-side">
        <div className="login-form-wrap">
          <BrandLogo className="login-mobile-wordmark" />
          {children}
        </div>
        {footer && <span className="login-legal">{footer}</span>}
      </section>
    </main>
  )
}
