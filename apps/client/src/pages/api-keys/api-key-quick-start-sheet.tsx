import { Tabs } from '@base-ui/react/tabs'
import { ChevronRight } from 'lucide-react'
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
import { buildQuickStartCurl, getActivePoliciesUrl } from '@/libs/api-keys/describe'
import { useIsMobile } from '@/libs/hooks/use-mobile'

export interface ApiKeyQuickStartSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
}

const emptyResponse = JSON.stringify({ items: [], limit: 50, offset: 0, total: 0 }, null, 2)

export function ApiKeyQuickStartSheet({ open, onOpenChange, workspaceId }: ApiKeyQuickStartSheetProps) {
  const isMobile = useIsMobile()
  const url = getActivePoliciesUrl(apiBaseUrl, workspaceId)
  const curl = buildQuickStartCurl(apiBaseUrl, workspaceId)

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
            No API endpoint currently accepts workspace API keys. To fetch policies, use a signed-in user’s access token with active membership in this workspace.
          </SheetDescription>
        </SheetHeader>

        <div className="grid min-w-0 gap-5 px-6 pb-8">
          <p className="api-key-help">
            Store any workspace key you create as a secret. When endpoint support is added, send{' '}
            <code className="break-words">Authorization: Bearer $POLICYDESK_API_KEY</code> over HTTPS.
            Creating, listing, and revoking keys requires an owner or security admin’s session.
          </p>

          <section className="grid min-w-0 gap-2">
            <h3 className="m-0 text-sm font-semibold text-(--text-primary)">Fetch active policies</h3>
            <p className="api-key-help">
              The short-lived token carries all your account permissions. Keep it private. Use it for interactive requests and keep it out of CI.
              Sign in again after the time in <code>session.expiresAt</code>.
            </p>
            <details className="api-key-quickstart">
              <summary><ChevronRight aria-hidden="true" />Get a session access token</summary>
              <p className="api-key-help">
                Send a <strong>POST</strong> request to the sign-in URL below with <code>Content-Type: application/json</code>.
                In Postman, use <strong>Body → raw → JSON</strong> and replace the placeholders with your sign-in details.
                Copy <code>session.accessToken</code> from the response.
              </p>
              <div className="api-key-code-wrap">
                <pre className="api-key-code">{`${apiBaseUrl}/auth/sign-in

{"email":"you@example.com","password":"<your password>"}`}</pre>
              </div>
            </details>
            <p className="api-key-help">Active policies include only those effective on the current UTC date.</p>
            <Tabs.Root defaultValue="curl" className="min-w-0">
              <Tabs.List className="api-keys-tabs border-b border-(--border-default)" aria-label="Request examples">
                <Tabs.Tab className="api-keys-tab" value="curl">curl</Tabs.Tab>
                <Tabs.Tab className="api-keys-tab" value="postman">Postman</Tabs.Tab>
              </Tabs.List>
              <Tabs.Panel value="curl" className="pt-3">
                <p className="api-key-help">
                  Set <code className="break-words">POLICYDESK_ACCESS_TOKEN</code> to your access token in your shell.
                </p>
                <div className="api-key-code-wrap">
                  <div className="api-key-code-head">
                    <span>curl</span>
                    <CopyButton content={curl} variant="ghost" size="icon-sm" aria-label="Copy curl example" />
                  </div>
                  <pre className="api-key-code">{curl}</pre>
                </div>
              </Tabs.Panel>
              <Tabs.Panel value="postman" className="pt-3">
                <ol className="api-key-steps list-decimal">
                  <li>Create a request, select <strong>GET</strong>, and paste the URL below.</li>
                  <li>In <strong>Authorization</strong>, choose <strong>Bearer Token</strong> and enter your access token.</li>
                  <li>In <strong>Headers</strong>, Postman adds <code>Authorization: Bearer &lt;access_token&gt;</code>. Leave the body empty and select <strong>Send</strong>.</li>
                </ol>
                <div className="api-key-code-wrap">
                  <div className="api-key-code-head">
                    <span>Request URL</span>
                    <CopyButton content={url} variant="ghost" size="icon-sm" aria-label="Copy Postman URL" />
                  </div>
                  <pre className="api-key-code">{url}</pre>
                </div>
              </Tabs.Panel>
            </Tabs.Root>
          </section>

          <section className="grid min-w-0 gap-2">
            <h3 className="m-0 text-sm font-semibold text-(--text-primary)">Response</h3>
            <p className="api-key-help">
              <strong>200 OK</strong> returns a page of policies. This example has no matching policies.
            </p>
            <div className="api-key-code-wrap">
              <pre className="api-key-code">{emptyResponse}</pre>
            </div>
            <ul className="api-key-steps list-disc">
              <li><strong>401</strong> Sign in again and use a valid session access token.</li>
              <li><strong>403</strong> Check the workspace ID and confirm your account has an active membership there.</li>
              <li><strong>404</strong> Check the API host, the <code>/api/v1</code> prefix, and the route path.</li>
            </ul>
          </section>
        </div>
      </SheetContent>
    </Sheet>
  )
}
