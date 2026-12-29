import { type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Check } from 'lucide-react'
import { BrandLogo } from '@/components/brand-logo'
import { BRAND } from '@/constants/brand'
import { indexOf, STEPS, type SetupStep } from './setup-steps'
import './setup.css'

/** The wizard's own shell: a rounded panel on the canvas, a quiet rail on desktop, a progress line on phones. */
export function SetupFrame({ step, finishing = false, bare = false, children }: { step?: SetupStep; finishing?: boolean; bare?: boolean; children: ReactNode }) {
  const current = step ? indexOf(step) : 0
  return <div className="setup-page">
    <div className={`setup-shell${bare ? ' is-bare' : ''}`}>
      {!bare && step && <SetupRail current={current} finishing={finishing} />}
      <main className="setup-main">
        {bare ? <div className="setup-bare-col"><BrandLogo className="setup-wordmark" />{children}</div>
          : <>
            <SetupMobileProgress current={current} finishing={finishing} />
            <div className="setup-col">{children}</div>
          </>}
      </main>
    </div>
  </div>
}

function SetupRail({ current, finishing }: { current: number; finishing: boolean }) {
  const { t } = useTranslation()
  return <aside className="setup-rail" aria-label={t('setup.frame.progressAria')}>
    <BrandLogo inverse className="setup-logo" />
    <div className="setup-rail-body">
      <h2>{t('setup.frame.heading', { name: BRAND.name })}</h2>
      <p>{t('setup.frame.lede')}</p>
      <ol className="setup-steps">
        {STEPS.map((item, index) => {
          const state = index < current ? 'done' : index === current ? 'current' : 'todo'
          return <li key={item.id} className={state} aria-current={state === 'current' ? 'step' : undefined}>
            <span className="setup-mark" aria-hidden="true">{state === 'done' ? <Check /> : index + 1}</span>
            <span><strong>{t(item.title)}</strong>{item.hint && <small>{t(item.hint)}</small>}
              {state === 'done' && <span className="sr-only">{t('setup.frame.srDone')}</span>}{state === 'todo' && <span className="sr-only">{t('setup.frame.srTodo')}</span>}</span>
          </li>
        })}
      </ol>
      {finishing && <p className="setup-final">{t('setup.frame.final')}</p>}
    </div>
    <p className="setup-rail-foot">{t('setup.frame.railFoot')}</p>
  </aside>
}

function SetupMobileProgress({ current, finishing }: { current: number; finishing: boolean }) {
  const { t } = useTranslation()
  return <div className="setup-mtop">
    <BrandLogo className="setup-wordmark" />
    <div className="setup-mprog">
      <p><span>{t('setup.frame.mobileStep', { current: current + 1, total: STEPS.length, title: t(STEPS[current].title) })}</span>{finishing && <span>{t('setup.frame.mobileFinal')}</span>}</p>
      <div className="setup-bar" aria-hidden="true">{STEPS.map((item, index) => <i key={item.id} className={index < current ? 'd' : index === current ? 'c' : ''} />)}</div>
    </div>
  </div>
}
