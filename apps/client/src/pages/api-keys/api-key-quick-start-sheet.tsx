import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { CopyButton } from '@/components/ui/copy-button'
import { SheetGrab } from '@/components/shell/sheet-grab'
import { apiBaseUrl } from '@/libs/api/config'
import { buildQuickStartCurl } from '@/libs/api-keys/describe'
import { API_KEY_MAX_ACTIVE } from '@/libs/api-keys/types'
import { useIsMobile } from '@/libs/hooks/use-mobile'

export interface ApiKeyQuickStartSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
}

export function ApiKeyQuickStartSheet({ open, onOpenChange, workspaceId }: ApiKeyQuickStartSheetProps) {
  const isMobile = useIsMobile()
  const snippet = buildQuickStartCurl(apiBaseUrl, workspaceId)

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side={isMobile ? 'bottom' : 'right'}
        className={isMobile ? 'max-h-[90vh] overflow-y-auto rounded-t-2xl' : 'w-full max-w-[460px] overflow-y-auto sm:max-w-[460px]'}
      >
        {isMobile && <SheetGrab onDismiss={() => onOpenChange(false)} />}
        <SheetHeader className="px-6 pt-6">
          <SheetTitle>How to use a key</SheetTitle>
          <SheetDescription>
            Store the key as a secret in your tool, then send it as a bearer token. A key can read this workspace’s active policies and nothing else.
          </SheetDescription>
        </SheetHeader>
        <div className="grid gap-5 px-6 pb-8">
          <section className="grid gap-2">
            <h3 className="m-0 text-sm font-semibold text-(--text-primary)">Try it</h3>
            <div className="api-key-code-wrap">
              <div className="api-key-code-head">
                <span>curl</span>
                <CopyButton
                  content={snippet}
                  variant="ghost"
                  size="icon-sm"
                  className="api-key-code-copy"
                  aria-label="Copy curl example"
                />
              </div>
              <pre className="api-key-code">{snippet}</pre>
            </div>
            <p className="api-key-help">
              Send keys over HTTPS only (localhost is allowed for local testing or a same-machine TLS proxy).
            </p>
          </section>

          <section className="grid gap-2">
            <h3 className="m-0 text-sm font-semibold text-(--text-primary)">Replace a key without downtime</h3>
            <ol className="api-key-steps">
              <li>Create a new key with the same tool name.</li>
              <li>Update the secret in your tool and check a request succeeds.</li>
              <li>Revoke the old key once its “last used” stops changing.</li>
            </ol>
            <p className="api-key-help">
              You need a free slot: a workspace can hold {API_KEY_MAX_ACTIVE} active keys.
            </p>
          </section>

          <section className="grid gap-1">
            <h3 className="m-0 text-sm font-semibold text-(--text-primary)">More details</h3>
            <p className="api-key-help">
              See <code>docs/api-keys.md</code> in the repository for status codes, rate limits, and rotation notes.
            </p>
          </section>
        </div>
      </SheetContent>
    </Sheet>
  )
}
