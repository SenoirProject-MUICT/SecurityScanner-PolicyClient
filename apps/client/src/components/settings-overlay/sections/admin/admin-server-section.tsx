import { CopyButton } from '@/components/ui/copy-button'
import { SettingsRow } from '@/components/settings/settings-row'
import { apiBaseUrl } from '@/libs/api/client'
import { useRuntimeModeStore } from '@/stores/runtime-mode-store'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'

export default function AdminServerSection() {
  const address = new URL(apiBaseUrl, window.location.origin).href
  const isProd = useRuntimeModeStore((state) => state.isProd)
  return <>
    <SectionHeader section={sectionById('admin-server')} />
    <SettingsRow rowId="api-address" label="API address" help={isProd ? 'This is where Zentra sends requests.' : 'Your demo data stays in this browser.'}>
      {isProd
        ? <div className="so-inline"><code className="min-w-0 [overflow-wrap:anywhere]">{address}</code><CopyButton content={address} variant="outline" aria-label="Copy API address" /></div>
        : <span className="so-status is-warning">Local demo mode</span>}
    </SettingsRow>
  </>
}
