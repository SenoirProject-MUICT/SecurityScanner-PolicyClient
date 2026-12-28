import { ChevronDown, LockOpen } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { CopyTextField } from '@/components/ui/copy-text-field'
import { isUnencryptedPage } from '@/libs/platform/connection'

export const unencryptedOwnerText = 'Others on this network can read passwords and everything people open here.'
export const addressCommand = 'sudo zentra address'

export function ConnectionNotice({ before }: { before: 'code' | 'owner' | 'sign-in' }) {
  if (!isUnencryptedPage()) return null
  return <Collapsible className="flex items-start gap-2.5 border-y py-2.5 text-sm leading-relaxed">
    <LockOpen aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-[var(--warning-text)]" />
    <div className="min-w-0 flex-1">
      <strong className="font-semibold text-[var(--warning-text)]">Not encrypted</strong>
      <p className="text-muted-foreground">{before === 'code'
        ? 'Others on this network can read the code and the password you choose next.'
        : 'Others on this network can read your password and everything you open.'}</p>
      <CollapsibleTrigger className="mt-1 inline-flex items-center gap-1 text-sm underline underline-offset-4">
        What you can do <ChevronDown aria-hidden="true" className="size-3.5" />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2 text-muted-foreground">
        {before === 'sign-in' ? <ul className="list-disc space-y-1 pl-4">
          <li>Use a password you don’t use anywhere else.</li>
          <li>Sign in only on a network you trust.</li>
          <li>Ask your platform owner to turn on encryption.</li>
        </ul> : <div className="grid gap-2">
          <p>Turn on encryption first. On the server, run:</p>
          <CopyTextField label="command" value={addressCommand} />
          <p>Then open the new address and go on there. Only testing, on a network you trust? You can go on without it.</p>
        </div>}
      </CollapsibleContent>
    </div>
  </Collapsible>
}
