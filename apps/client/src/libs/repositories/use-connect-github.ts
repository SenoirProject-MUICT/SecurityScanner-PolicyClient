import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useRepositoryConnectionActions } from './hooks'
import type { ConnectOptions } from './types'

/** "Connect GitHub": leaves for GitHub in API mode, connects in place in mock mode. */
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
      } else toast.success('GitHub connected', { description: `${result.connection.repositories.filter((repository) => repository.isLinked).length} repositories are linked.` })
    } catch (cause) { toast.error('Could not connect GitHub', { description: cause instanceof Error ? cause.message : 'Please try again.' }) }
  }

  return { startConnect, isConnecting: isConnecting || isLeaving }
}
