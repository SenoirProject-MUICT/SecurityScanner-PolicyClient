import { useTranslation } from 'react-i18next'
import { ChevronDown, Copy, KeyRound, LockKeyhole, LockOpen, Mail, Monitor } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { CopyTextField } from '@/components/ui/copy-text-field'
import { FeatureStatusRow } from '@/components/settings/feature-status-row'
import { SettingsRow } from '@/components/settings/settings-row'
import { StateView } from '@/components/state-view/state-view'
import { ADDRESS_COMMAND, isIpAddressHostname, isLoopbackHostname, isUnencryptedPage, UNENCRYPTED_OWNER_TEXT } from '@/libs/platform/connection'
import { usePlatformServer } from '@/libs/platform/hooks'
import type { PlatformServer } from '@/libs/platform/types'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'

const certificateNotes = {
  auto: 'admin.server.cert.auto',
  files: 'admin.server.cert.files',
  own: 'admin.server.cert.own',
  proxy: 'admin.server.cert.proxy',
} as const

const disabledFeatures = [
  [KeyRound, 'apiKeys'],
  [Mail, 'email'],
  [Copy, 'copy'],
] as const

const reminderSteps = ['signIn', 'oldAddress', 'links', 'github', 'apiKeys', 'nothingChanges'] as const

type ReminderKind = 'http' | 'ip'

/** A quiet line for a company server reached by IP or without encryption. */
function addressReminder(data: PlatformServer, unencrypted: boolean, loopbackHttp: boolean): ReminderKind | null {
  if (data.installKind !== 'server' || loopbackHttp) return null
  let url: URL
  try {
    url = new URL(data.appUrl)
  } catch {
    return null
  }
  if (isLoopbackHostname(url.hostname)) return null
  if (unencrypted || data.connection === 'http' || url.protocol === 'http:') return 'http'
  return isIpAddressHostname(url.hostname) ? 'ip' : null
}

function AddressReminder({ kind }: { kind: ReminderKind }) {
  const { t } = useTranslation('settings')
  return <Collapsible className="grid gap-1.5 text-sm text-muted-foreground">
    <p className="max-w-[62ch] text-pretty">
      <strong className="font-semibold text-foreground">{t(kind === 'http' ? 'admin.server.reminder.httpTitle' : 'admin.server.reminder.ipTitle')}</strong>{' '}
      {t(kind === 'http' ? 'admin.server.reminder.httpBody' : 'admin.server.reminder.ipBody')}{' '}
      <CollapsibleTrigger className="group inline-flex min-h-11 items-center gap-1 font-medium text-foreground underline decoration-[var(--border-control)] underline-offset-3 sm:min-h-[30px]">
        {t('admin.server.reminder.showHow')}
        <ChevronDown aria-hidden="true" className="size-3.5 transition-transform group-aria-expanded:rotate-180" />
      </CollapsibleTrigger>
    </p>
    <CollapsibleContent className="grid gap-2">
      <p>{t('admin.server.reminder.runOnServer')}</p>
      <CopyTextField value={ADDRESS_COMMAND} label="command" />
      <ul className="grid list-disc gap-1 pl-5">
        {reminderSteps.map((step) => <li key={step}>{t(`admin.server.reminder.steps.${step}`)}</li>)}
      </ul>
    </CollapsibleContent>
  </Collapsible>
}

export default function AdminServerSection() {
  const { t } = useTranslation('settings')
  const server = usePlatformServer()
  const address = window.location.origin
  const unencrypted = isUnencryptedPage()
  const loopbackHttp = window.location.protocol === 'http:' && !unencrypted
  const data = server.data
  const certificate = data?.connection && data.connection !== 'http' ? t(certificateNotes[data.connection as keyof typeof certificateNotes]) : null
  const reminder = data ? addressReminder(data, unencrypted, loopbackHttp) : null

  return <>
    <SectionHeader section={sectionById('admin-server')} />
    {!data ? server.isError ? (
      <StateView kind="error" size="section" headingLevel={3} illustration={false} className="so-server-failed"
        title={t('admin.server.loadError')} description={t('admin.server.loadErrorBody')}
        action={{ label: t('admin.server.tryAgain'), busy: server.isFetching, onClick: () => void server.refetch() }} />
    ) : <div className="so-skeleton" aria-busy="true"><span className="sr-only">{t('admin.server.loading')}</span><i /><i /><i /></div> : <>
      <SettingsRow label={t('admin.server.connection')}>
        {unencrypted ? <div className="grid gap-2 text-sm text-muted-foreground">
          <span className="flex items-center gap-1.5 font-semibold text-[var(--warning-text)]"><LockOpen className="size-4" aria-hidden="true" />{t('admin.server.notEncrypted')}</span>
          <p>{UNENCRYPTED_OWNER_TEXT}</p>
          <p>{t('admin.server.runToEncrypt')}</p>
          <CopyTextField value={ADDRESS_COMMAND} label="command" />
        </div> : data.installKind === 'trial' || loopbackHttp ? <div className="grid gap-1 text-sm text-muted-foreground">
          <span className="flex items-center gap-1.5 font-semibold text-foreground"><Monitor className="size-4" aria-hidden="true" />{t('admin.server.computerOnly')}</span>
          {data.installKind === 'trial' && <p>{t('admin.server.nobodyElse')}</p>}
        </div> : <div className="grid gap-1 text-sm text-muted-foreground">
          <span className="flex items-center gap-1.5 font-semibold text-[var(--success-text)]"><LockKeyhole className="size-4" aria-hidden="true" />{t('admin.server.encrypted')}</span>
          {certificate && <p>{certificate}</p>}
        </div>}
      </SettingsRow>
      {reminder && <AddressReminder kind={reminder} />}
      {unencrypted && <SettingsRow label={t('admin.server.offUntilThen')} help={t('admin.server.offUntilThenHelp')}>
        <ul className="fsr-list w-full">
          {disabledFeatures.map(([Icon, key]) => <FeatureStatusRow key={key}
            icon={<Icon strokeWidth={1.75} />} name={t(`admin.server.features.${key}.name`)} status="cant-use" tip={t(`admin.server.features.${key}.tip`)} />)}
        </ul>
      </SettingsRow>}
      <SettingsRow rowId="zentra-address" label={t('admin.server.zentraAddress')} help={data.installKind === 'trial' ? t('admin.server.zentraAddressTrialHelp') : t('admin.server.zentraAddressHelp')}>
        <div className="grid w-full min-w-0 gap-1.5">
          <CopyTextField value={data.appUrl} label="address" />
          {address !== data.appUrl && <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {t('admin.server.openedAt', { address })}
          </p>}
        </div>
      </SettingsRow>
      <SettingsRow rowId="api-address" label={t('admin.server.apiAddress')} help={t('admin.server.apiAddressHelp')}>
        <CopyTextField value={data.apiUrl} label="address" />
      </SettingsRow>
    </>}
  </>
}
