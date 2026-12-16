import { useNavigate } from 'react-router'
import { withWorkspaceId } from '@/libs/workspaces/navigation'

/**
 * The one place that decides where "App settings" goes. Today it is the App settings page;
 * when App settings becomes an overlay, change this function and nothing else.
 */
export function useOpenAppSettings(workspaceId?: string) {
  const navigate = useNavigate()
  return () => navigate(withWorkspaceId('/app-settings', workspaceId ?? ''))
}
