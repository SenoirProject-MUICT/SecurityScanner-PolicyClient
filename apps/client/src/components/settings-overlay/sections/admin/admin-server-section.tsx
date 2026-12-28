import { CircleHelp, LockKeyhole, LockOpen, Monitor } from 'lucide-react'
import { CopyTextField } from '@/components/ui/copy-text-field'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SettingsRow } from '@/components/settings/settings-row'
import { StateView } from '@/components/state-view/state-view'
import { ADDRESS_COMMAND, isUnencryptedPage, UNENCRYPTED_OWNER_TEXT } from '@/libs/platform/connection'
import { usePlatformServer } from '@/libs/platform/hooks'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'

const certificateNotes = {
  auto: 'The certificate renews by itself.',
  files: 'Your company’s own certificate.',
  own: 'Zentra’s own certificate. Browsers show a warning the first time.',
  proxy: 'Your company’s proxy takes care of it.',
}

const disabledFeatures = [
  ['API keys', 'API keys need encryption. Until then, Zentra refuses them.'],
  ['Email', 'Email needs encryption, so the key of your email service stays secret.'],
  ['Copy buttons', 'Browsers block copying here. Use “Select text” instead.'],
]

export default function AdminServerSection() {
  const server = usePlatformServer()
  const address = window.location.origin
  const unencrypted = isUnencryptedPage()
  const loopbackHttp = window.location.protocol === 'http:' && !unencrypted
  const data = server.data
  const certificate = data?.connection && data.connection !== 'http' ? certificateNotes[data.connection] : null

  return <>
    <SectionHeader section={sectionById('admin-server')} />
    {!data ? server.isError ? (
      <StateView kind="error" size="section" headingLevel={3} illustration={false} className="so-server-failed"
        title="Couldn’t load the server details" description="Check your connection and try again."
        action={{ label: 'Try again', busy: server.isFetching, onClick: () => void server.refetch() }} />
    ) : <div className="so-skeleton" aria-busy="true"><span className="sr-only">Loading</span><i /><i /><i /></div> : <>
      <SettingsRow label="Connection">
        {unencrypted ? <div className="grid gap-2 text-sm text-muted-foreground">
          <span className="flex items-center gap-1.5 font-semibold text-[var(--warning-text)]"><LockOpen className="size-4" aria-hidden="true" />Not encrypted</span>
          <p>{UNENCRYPTED_OWNER_TEXT}</p>
          <p>To turn on encryption, run this on the server:</p>
          <CopyTextField value={ADDRESS_COMMAND} label="command" />
        </div> : data.installKind === 'trial' || loopbackHttp ? <div className="grid gap-1 text-sm text-muted-foreground">
          <span className="flex items-center gap-1.5 font-semibold text-foreground"><Monitor className="size-4" aria-hidden="true" />This computer only</span>
          {data.installKind === 'trial' && <p>Nobody else can open this Zentra.</p>}
        </div> : <div className="grid gap-1 text-sm text-muted-foreground">
          <span className="flex items-center gap-1.5 font-semibold text-[var(--success-text)]"><LockKeyhole className="size-4" aria-hidden="true" />Encrypted</span>
          {certificate && <p>{certificate}</p>}
        </div>}
      </SettingsRow>
      {unencrypted && <SettingsRow label="Off until then" help="These come back by themselves once Zentra is encrypted.">
        <ul className="grid w-full gap-2 text-sm">
          {disabledFeatures.map(([name, tip]) => <li key={name} className="flex items-center gap-1.5">
            {name}
            <Tooltip>
              <TooltipTrigger className="inline-flex min-h-6 items-center rounded text-muted-foreground" aria-label={`Why can’t I use ${name}?`}>
                <CircleHelp className="size-3.5" aria-hidden="true" />
              </TooltipTrigger>
              <TooltipContent>{tip}</TooltipContent>
            </Tooltip>
            <span className="ml-auto text-muted-foreground">Can’t use</span>
          </li>)}
        </ul>
      </SettingsRow>}
      <SettingsRow rowId="zentra-address" label="Zentra address" help={data.installKind === 'trial' ? 'What you open in the browser.' : 'What people open in the browser.'}>
        <CopyTextField value={data.appUrl} label="address" />
      </SettingsRow>
      <SettingsRow rowId="api-address" label="API address" help="What your tools connect to.">
        <CopyTextField value={data.apiUrl} label="address" />
      </SettingsRow>
      {address !== data.appUrl && <p className="mt-3 text-sm text-muted-foreground [overflow-wrap:anywhere]">
        You opened Zentra at {address}. Links that Zentra makes use the address above.
      </p>}
    </>}
  </>
}
