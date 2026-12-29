import { useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { StateView } from '@/components/state-view/state-view'
import { onDate } from '@/libs/disconnected-history/format'
import type { HistoryDeletion } from '@/libs/history-deletion/types'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'

/** What an old link shows once its history was deleted. */
export function DeletedHistory({ deletion }: { deletion: HistoryDeletion }) {
  const { t } = useTranslation('reviews')
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const navigate = useNavigate()
  const who = deletion.deleted_by_name ? t('scanHistory.deleted.whoNamed', { name: deletion.deleted_by_name }) : t('scanHistory.deleted.whoOwner')

  return <div className="w-full [overflow-wrap:anywhere]">
    <StateView kind="not-found" headingLevel={1} title={t('scanHistory.deleted.title')}
      description={t('scanHistory.deleted.body', { who, repository: deletion.repository_name, date: onDate(deletion.deleted_at) })}
      action={{ label: t('repositories.backToRepository'), onClick: () => void navigate(withWorkspaceId('/repositories', workspaceId)) }} />
  </div>
}
