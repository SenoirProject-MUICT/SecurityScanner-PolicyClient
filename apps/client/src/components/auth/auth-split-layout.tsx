import type { CSSProperties, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Check } from 'lucide-react'
import { BrandLogo } from '@/components/brand-logo'
import { BRAND } from '@/constants/brand'

const ROLLING_KEYS = ['auth.layout.rolling1', 'auth.layout.rolling2', 'auth.layout.rolling3'] as const

export function AuthSplitLayout({
  children,
  footer,
}: {
  children: ReactNode
  footer?: string
}) {
  const { t } = useTranslation()
  const legal = footer ?? t('auth.layout.legal')
  return (
    <main className="login-page">
      <section className="login-story">
        <a className="wordmark" href="/" aria-label={t('auth.layout.homeAria', { name: BRAND.name })}><BrandLogo inverse /></a>
        <div className="login-story-content">
          <p className="login-signature">{t('auth.layout.signature', { name: BRAND.name })}</p>
          <h1>
            {t('auth.layout.headline')}<br />
            <span className="sr-only">{t('auth.layout.srHeadline')}</span>
            <span className="login-rolling-words" aria-hidden="true">
              <span>
                {ROLLING_KEYS.map((key, index) => (
                  <span key={key} style={{ '--roll-delay': `${-index * 3}s` } as CSSProperties}>{t(key)}</span>
                ))}
              </span>
            </span>
          </h1>
          <p>{t('auth.layout.paragraph')}</p>
          <div className="login-points">
            <span><Check size={14} /> {t('auth.layout.point1')}</span>
            <span><Check size={14} /> {t('auth.layout.point2')}</span>
            <span><Check size={14} /> {t('auth.layout.point3')}</span>
          </div>
        </div>
        <span className="login-story-footer">{t('auth.layout.footer')}</span>
      </section>
      <section className="login-form-side">
        <div className="login-form-wrap">
          <BrandLogo className="login-mobile-wordmark" />
          {children}
        </div>
        {legal && <span className="login-legal">{legal}</span>}
      </section>
    </main>
  )
}
