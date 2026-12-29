import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { useOpenSettings } from '@/components/shell/open-settings'
import { PlainState } from '../../plain-state'

export function AdminLostAccess() {
  const { t } = useTranslation('settings')
  const openSettings = useOpenSettings()
  return (
    <PlainState
      role="status"
      title={t('adminLostAccess.title')}
      body={t('adminLostAccess.body')}
      action={
        <Button type="button" variant="outline" size="sm" onClick={() => openSettings('account')}>
          {t('adminLostAccess.goToAccount')}
        </Button>
      }
    />
  )
}
