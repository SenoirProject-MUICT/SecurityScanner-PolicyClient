import { useTranslation } from 'react-i18next'
import { Copy, KeyRound, LockKeyhole, LockOpen, Mail, Monitor } from 'lucide-react'
import { CopyTextField } from '@/components/ui/copy-text-field'
import { FeatureStatusRow } from '@/components/settings/feature-status-row'
import { SettingsRow } from '@/components/settings/settings-row'
import { StateView } from '@/components/state-view/state-view'
import { ADDRESS_COMMAND, isUnencryptedPage, UNENCRYPTED_OWNER_TEXT } from '@/libs/platform/connection'
import { usePlatformServer } from '@/libs/platform/hooks'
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

export default function AdminServerSection() {
  const { t } = useTranslation('settings')
  const server = usePlatformServer()
  const address = window.location.origin
  const unencrypted = isUnencryptedPage()
  const loopbackHttp = window.location.protocol === 'http:' && !unencrypted
  const data = server.data
  const certificate = data?.connection && data.connection !== 'http' ? t(certificateNotes[data.connection as keyof typeof certificateNotes]) : null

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
