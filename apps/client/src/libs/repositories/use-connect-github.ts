import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import i18n from '@/libs/i18n'
import { useRepositoryConnectionActions } from './hooks'
import type { ConnectOptions } from './types'

/** "Connect GitHub": leaves for GitHub in API mode, connects in place in mock mode. */
const tr = (key: string, options?: Record<string, unknown>) =>
  (i18n.t as unknown as (key: string, options?: Record<string, unknown>) => string)(`reviews:github.sync.${key}`, { ...(options ?? {}), lng: i18n.language })

export function useConnectGithub() {
  const { connect, isConnecting } = useRepositoryConnectionActions()
  const [isLeaving, setIsLeaving] = useState(false)

  // Coming back with the browser's Back button can restore this page as it was left.
  useEffect(() => {
    const restore = () => setIsLeaving(false)
    window.addEventListener('pageshow', restore)
    return () => window.removeEventListener('pageshow', restore)
  }, [])

  async function startConnect(options?: ConnectOptions) {
    try {
      const result = await connect(options)
      if (result.kind === 'redirect') {
        setIsLeaving(true)
        window.location.assign(result.url)
      } else {
        const linked = result.connection.repositories.filter((repository) => repository.isLinked).length
        toast.success(tr('connectedToast'), { description: tr(linked === 1 ? 'connectedToastBodyOne' : 'connectedToastBody', { count: linked }) })
      }
    } catch (cause) { toast.error(tr('connectFailedToast'), { description: cause instanceof Error ? cause.message : tr('connectFailedBody') }) }
  }

  return { startConnect, isConnecting: isConnecting || isLeaving }
}
