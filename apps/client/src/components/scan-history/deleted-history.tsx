import { useNavigate } from 'react-router'
import { StateView } from '@/components/state-view/state-view'
import { onDate } from '@/libs/disconnected-history/format'
import type { HistoryDeletion } from '@/libs/history-deletion/types'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'

/** What an old link shows once its history was deleted. */
export function DeletedHistory({ deletion }: { deletion: HistoryDeletion }) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const navigate = useNavigate()
  const who = deletion.deleted_by_name ? `${deletion.deleted_by_name}, the workspace owner,` : 'The workspace owner'

  return <div className="w-full [overflow-wrap:anywhere]">
    <StateView kind="not-found" headingLevel={1} title="This history was deleted"
      description={`${who} deleted the history of ${deletion.repository_name} on ${onDate(deletion.deleted_at)}.`}
      action={{ label: 'Back to Repository', onClick: () => void navigate(withWorkspaceId('/repositories', workspaceId)) }} />
  </div>
}
