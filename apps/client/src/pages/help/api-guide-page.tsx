import { useState } from 'react'
import { CopyButton } from '@/components/ui/copy-button'
import { apiBaseUrl } from '@/libs/api/config'

const FULL_GUIDE_URL = 'https://github.com/SenoirProject-MUICT/SecurityScanner-PolicyClient/blob/main/docs/policies-api.md'

export function ApiGuidePage() {
  // A configured relative address is relative to this site.
  const server = new URL(apiBaseUrl, window.location.origin).href.replace(/\/$/, '')
  const request = `curl -sS -H "Authorization: Bearer $POLICYDESK_API_KEY" \\\n  "${server}/workspaces/$WORKSPACE_ID/scanner/policies"`
  const [copy, setCopy] = useState<'idle' | 'copied' | 'blocked'>('idle')

  return <article className="help-page">
    <h1>Get your policies in one call</h1>
    <p className="help-intro">Send one GET request with a scanner key. You get every policy back as JSON.</p>
    <section className="help-code" aria-label="Request">
      <div className="help-code-head">
        <span>curl</span>
        <CopyButton className="help-action" variant="ghost" size="sm" content={request} isCopied={copy === 'copied'} aria-label={copy === 'copied' ? 'Copied' : 'Copy the request'} onCopyChange={(copied) => setCopy(copied ? 'copied' : 'idle')} onCopyError={() => setCopy('blocked')}>
          {copy === 'copied' ? 'Copied' : 'Copy'}
        </CopyButton>
      </div>
      <pre><code>{request}</code></pre>
    </section>
    <p className="help-note" role="status">{copy === 'blocked' && 'Your browser blocked copying. Select the text and copy it yourself.'}</p>
    <p className="help-text">Put your workspace’s ID in place of <code>$WORKSPACE_ID</code> and a scanner key in place of <code>$POLICYDESK_API_KEY</code>.</p>
    <p className="help-text"><a href={FULL_GUIDE_URL} target="_blank" rel="noreferrer">Read the full API guide</a></p>
  </article>
}
