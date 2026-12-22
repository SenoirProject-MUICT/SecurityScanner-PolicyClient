import { usePlatformRole } from '@/libs/platform/hooks'
import { useGithubAppVisibility } from '@/libs/repositories/hooks'
import { cn } from '@/libs/utils'

/** A private App can only be installed on the account it is registered under, which a workspace cannot change. */
export function PrivateAppNote({ className }: { className?: string }) {
  const isPrivate = useGithubAppVisibility().visibility === 'private'
  const { isPlatformOwner } = usePlatformRole(isPrivate)
  if (!isPrivate) return null
  return <p className={cn('max-w-[56ch] text-muted-foreground', className)}>
    This GitHub App is private, so you may not be able to pick your own account. {isPlatformOwner ? 'Make it public from GitHub App settings.' : 'Ask the platform owner to make it public.'}
  </p>
}
