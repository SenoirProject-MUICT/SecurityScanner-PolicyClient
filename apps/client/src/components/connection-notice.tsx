import type { ReactNode } from 'react'
import { ChevronDown, LockOpen } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { CopyTextField } from '@/components/ui/copy-text-field'
import { ADDRESS_COMMAND, isUnencryptedPage } from '@/libs/platform/connection'

export function ConnectionNotice({ before }: { before: 'code' | 'owner' | 'sign-in' }) {
  if (!isUnencryptedPage()) return null
  return <Collapsible role="note" className="grid grid-cols-[16px_minmax(0,1fr)] gap-x-2 text-[13.5px] leading-normal">
    <LockOpen aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-[var(--warning-text)]" />
    <div className="min-w-0 flex-1">
      <strong className="block font-semibold text-[var(--warning-text)]">Not encrypted</strong>
      <p className="mt-px text-pretty text-[var(--text-secondary)]">{before === 'code'
        ? 'Others on this network can read the code and the password you choose next.'
        : 'Others on this network can read your password and everything you open.'}</p>
      <ConnectionHelpTrigger>What you can do</ConnectionHelpTrigger>
      <CollapsibleContent className="py-1 text-[var(--text-secondary)]">
        {before === 'sign-in' ? <ul className="list-disc space-y-1 pl-4">
          <li>Use a password you don’t use anywhere else.</li>
          <li>Sign in only on a network you trust.</li>
          <li>Ask your platform owner to turn on encryption.</li>
        </ul> : <div className="grid gap-2">
          <p>Turn on encryption first. On the server, run:</p>
          <CopyTextField label="command" value={ADDRESS_COMMAND} />
          <p>Then open the new address and go on there. Only testing, on a network you trust? You can go on without it.</p>
        </div>}
      </CollapsibleContent>
    </div>
  </Collapsible>
}

export function ConnectionHelpTrigger({ children }: { children: ReactNode }) {
  return <CollapsibleTrigger className="group mt-0.5 inline-flex min-h-11 items-center gap-[5px] text-[13px] font-medium text-[var(--text-primary)] underline decoration-[var(--border-control)] underline-offset-3 sm:min-h-[30px]">
    {children} <ChevronDown aria-hidden="true" className="size-3.5 group-aria-expanded:rotate-180" />
  </CollapsibleTrigger>
}
