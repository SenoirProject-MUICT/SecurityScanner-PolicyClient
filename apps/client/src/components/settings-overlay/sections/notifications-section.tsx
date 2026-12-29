import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Lock } from 'lucide-react'
import { InfoTip } from '@/components/notification-settings/info-tip'
import { SaveBar } from '@/components/notification-settings/save-bar'
import '@/components/notification-settings/notification-settings.css'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Switch } from '@/components/ui/switch'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { useNotificationPreferences } from '@/libs/notifications/preferences-hooks'
import type { PreferencesInput } from '@/libs/notifications/types'
import { useReportDirty } from '../settings-context'
import { SectionHeader } from '../section-header'
import { sectionById } from '../sections'
import '@/components/settings/settings-button.css'

const CATEGORY_KEYS = {
  app: {
    label: 'notificationsSection.category.app.label',
    help: 'notificationsSection.category.app.help',
    tip: 'notificationsSection.category.app.tip',
  },
  workspace: {
    label: 'notificationsSection.category.workspace.label',
    help: 'notificationsSection.category.workspace.help',
    tip: 'notificationsSection.category.workspace.tip',
  },
  account: {
    label: 'notificationsSection.category.account.label',
    help: 'notificationsSection.category.account.help',
    tip: 'notificationsSection.category.account.tip',
  },
} as const

export default function NotificationsSection() {
  const { t } = useTranslation('settings')
  const { query, save } = useNotificationPreferences()
  const reportDirty = useReportDirty()
  // The draft holds only what was changed; everything else shows the saved value, so Cancel is just clearing it.
  const [draft, setDraft] = useState<Partial<PreferencesInput>>({})
  const saved = query.data
  const shown = saved && { app: draft.app ?? saved.app, workspace: draft.workspace ?? saved.workspace }
  const dirty = Boolean(saved && shown && (shown.app !== saved.app || shown.workspace !== saved.workspace))
  const ids = { app: useId(), workspace: useId() }

  useEffect(() => { reportDirty(dirty) }, [dirty, reportDirty])
  useEffect(() => () => reportDirty(false), [reportDirty])

  function submit() {
    if (!shown || save.isPending) return
    save.mutate({ app: shown.app, workspace: shown.workspace }, { onSuccess: () => setDraft({}) })
  }

  const header = <SectionHeader section={sectionById('notifications')} />
  if (query.isPending) return <>
    {header}
    <div className="nfs-loading" aria-busy="true">
      <p>{t('notificationsSection.loading')}</p>
      <div className="settings-skeleton" /><div className="settings-skeleton" /><div className="settings-skeleton" />
    </div>
  </>
  if (query.isError || !saved || !shown) return <>
    {header}
    <Alert variant="destructive" className="nfs-alert">
      <AlertTitle>{t('notificationsSection.errorTitle')}</AlertTitle>
      <AlertDescription>{t('notificationsSection.errorBody')}</AlertDescription>
      <button type="button" className="settings-button settings-button-secondary settings-button-sm nfs-retry" onClick={() => void query.refetch()}>{t('notificationsSection.retry')}</button>
    </Alert>
  </>

  const saving = save.isPending
  const category = (key: 'app' | 'workspace') => {
    const keys = CATEGORY_KEYS[key]
    const label = t(keys.label)
    return <SettingsRow rowId={key} label={label} help={t(keys.help)} htmlFor={ids[key]}>
      <div className="nfs-switch-line" data-notification-row={key}>
        <Switch id={ids[key]} aria-label={label} checked={shown[key]} disabled={saving} onCheckedChange={(next) => setDraft((current) => ({ ...current, [key]: next }))} />
        <span aria-hidden="true">{shown[key] ? t('notificationsSection.on') : t('notificationsSection.off')}</span>
        <InfoTip name={t('notificationsSection.about', { name: label })}>{t(keys.tip)}</InfoTip>
      </div>
    </SettingsRow>
  }

  return <>
    {header}
    <form onSubmit={(event) => { event.preventDefault(); submit() }}>
      <SettingsSection id="notifications-categories" headingLevel="h3" title={t('notificationsSection.categoriesTitle')} description={t('notificationsSection.categoriesDescription')}>
        {category('app')}
        {category('workspace')}
        <SettingsRow rowId="account" label={t(CATEGORY_KEYS.account.label)} help={t(CATEGORY_KEYS.account.help)}>
          <div className="nfs-switch-line" data-notification-row="account">
            <span className="nfs-locked"><Lock aria-hidden="true" strokeWidth={1.75} />{t('notificationsSection.alwaysOn')}</span>
            <InfoTip name={t('notificationsSection.about', { name: t(CATEGORY_KEYS.account.label) })}>{t(CATEGORY_KEYS.account.tip)}</InfoTip>
          </div>
        </SettingsRow>
      </SettingsSection>
      <SaveBar
        dirty={dirty}
        saving={saving}
        saved={save.isSuccess}
        error={save.isError ? `${save.error.message || t('notificationsSection.somethingWrong')} ${t('notificationsSection.saveErrorTail')}` : undefined}
        onCancel={() => { setDraft({}); save.reset() }}
        onRetry={submit}
      />
    </form>
  </>
}
