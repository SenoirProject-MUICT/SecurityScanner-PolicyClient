import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { useSearchParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { apiBaseUrl } from '@/libs/api/config'
import { sendBlocked } from './send-blocked'
import { TryReplyArea } from './try-it-reply'
import { useTryCall, type Asked } from './use-try-call'
import './help-article.css'
import './try-it.css'

/** This server’s API, fixed when the app was built. Nothing a visitor types or links to can change it. */
const api = new URL(apiBaseUrl, window.location.origin)
const apiAddress = api.href.replace(/\/$/, '')

// The limits are the server’s defaults: scanner_policy_requests_per_minute and api_key_requests_per_minute.
const ENDPOINTS = {
  all: { name: 'All policies', path: '/scanner/policies', key: 'scanner key', limit: 30 },
  list: { name: 'A page at a time', path: '/workspaces/{workspaceId}/policies', key: 'regular key', limit: 120 },
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** What a header can carry: printable ASCII with no spaces. Anything else is a paste mistake. */
const KEY_CHARACTERS = /^[\x21-\x7e]+$/

/**
 * The live form of the help site. The key is held by this page and nowhere else: the field is not
 * controlled by React, which would copy its value into the markup.
 */
export function TryItPage({ title, intro }: { title: string; intro: string }) {
  const [params, setParams] = useSearchParams()
  const endpoint: Asked['endpoint'] = params.get('endpoint') === 'list' ? 'list' : 'all'
  const about = ENDPOINTS[endpoint]
  const blocked = sendBlocked(api, window.location, window.isSecureContext)
  const { reply, etag, send, reset, forgetEtag } = useTryCall()

  const keyInput = useRef<HTMLInputElement>(null)
  const sendButton = useRef<HTMLButtonElement>(null)
  const replyArea = useRef<HTMLElement>(null)
  const [key, setKey] = useState('')
  const [show, setShow] = useState(false)
  const [workspace, setWorkspace] = useState('')
  const [status, setStatus] = useState('active')
  const [on, setOn] = useState('')
  const [limit, setLimit] = useState('50')
  const [offset, setOffset] = useState('0')
  const [enabledOnly, setEnabledOnly] = useState(false)
  const [onlyIfChanged, setOnlyIfChanged] = useState(false)
  // Which call's refusal of the key has been answered by editing the key.
  const [editedSince, setEditedSince] = useState(0)

  const dropEtag = useCallback(() => {
    forgetEtag()
    setOnlyIfChanged(false)
  }, [forgetEtag])
  const clearKey = useCallback(() => {
    if (keyInput.current) keyInput.current.value = ''
    setKey('')
    setShow(false)
  }, [])

  // A page kept for Back keeps its memory, so leaving it, and coming back to it, empties it.
  useEffect(() => {
    const forget = () => {
      clearKey()
      setWorkspace('')
      setOn('')
      setLimit('50')
      setOffset('0')
      dropEtag()
      reset()
    }
    // At once: the browser may freeze the page before React would get to it.
    const leave = () => flushSync(forget)
    const back = (event: PageTransitionEvent) => { if (event.persisted) forget() }
    window.addEventListener('pagehide', leave)
    window.addEventListener('pageshow', back)
    return () => {
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('pageshow', back)
    }
  }, [clearKey, dropEtag, reset])

  // A reply belongs to the address that was called.
  useEffect(() => () => {
    reset()
    dropEtag()
  }, [endpoint, dropEtag, reset])

  const trimmed = key.trim()
  const keyMistake = trimmed && !KEY_CHARACTERS.test(trimmed) ? 'A key has no spaces or special characters.' : null
  // These values travel in the address, which servers write to their logs.
  const looksLikeKey = (value: string) => /pdk_/i.test(value) || (trimmed.length >= 8 && value.includes(trimmed))
  const keyElsewhere = [on, ...(endpoint === 'list' ? [workspace, limit, offset] : [])].some(looksLikeKey)
  const workspaceMistake = workspace.trim() && !looksLikeKey(workspace) && !UUID.test(workspace.trim())
    ? 'A workspace ID looks like 00000000-0000-0000-0000-000000000000.'
    : null

  const address = () => {
    const query = new URLSearchParams()
    if (endpoint === 'list') query.set('status', status)
    else if (enabledOnly) query.set('enabled', 'true')
    // A key pasted into the wrong field stays out, of the copied command too.
    const add = (name: string, value: string) => { if (value && !looksLikeKey(value)) query.set(name, value) }
    add('on', on.trim())
    if (endpoint === 'list') {
      add('limit', limit.trim() || '50')
      add('offset', offset.trim() || '0')
    }
    // Encoded, so a value can never add to the path, or run in a shell once copied.
    const path = about.path.replace('{workspaceId}', UUID.test(workspace.trim()) ? workspace.trim() : '$WORKSPACE_ID')
    const search = query.toString()
    return `${apiAddress}${path}${search ? `?${search}` : ''}`
  }

  const answer = reply.state === 'answer' ? reply : null
  const secondsLeft = useSecondsLeft(answer?.status === 429 ? answer : null)
  const sending = reply.state === 'sending'
  const ready = !blocked && !keyElsewhere && Boolean(trimmed) && !keyMistake && (endpoint === 'all' || UUID.test(workspace.trim()))
  const canSend = ready && !sending && secondsLeft === 0

  /** Clear also takes a key that was pasted into the wrong field; other values stay. */
  const clear = () => {
    if (looksLikeKey(workspace)) setWorkspace('')
    if (looksLikeKey(on)) setOn('')
    if (looksLikeKey(limit)) setLimit('50')
    if (looksLikeKey(offset)) setOffset('0')
    clearKey()
    dropEtag()
    if (sending) reset()
  }

  const call = (conditional = onlyIfChanged) => {
    if (!ready || sending || secondsLeft > 0) return
    void send({ url: address(), key: trimmed, etag: endpoint === 'all' && conditional ? etag : null, asked: { endpoint, enabledOnly, status } })
  }
  // A button in the reply goes away when pressed, so focus is moved first: to Send, or to the key if Send cannot take it.
  const focusForm = () => (ready ? sendButton : keyInput).current?.focus()

  const onEnter = (event: KeyboardEvent) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) call() }

  const choose = (next: Asked['endpoint']) => setParams(next === 'list' ? { endpoint: 'list' } : {}, { replace: true, preventScrollReset: true })

  const onKeyChange = (value: string) => {
    setKey(value)
    if (answer) setEditedSince(answer.call)
    // A call in flight, the wait and the ETag belong to the key that was sent.
    if (sending || answer?.status === 429) reset()
    dropEtag()
  }
  const rejected = answer?.status === 401 && editedSince !== answer.call

  return <div className="try-it">
    <h1>{title}</h1>
    <p className="intro">{intro}</p>

    <div className="req">
      <div className="field">
        <span className="lab" id="try-what">What to call</span>
        <ToggleGroup className="seg" aria-labelledby="try-what" value={[endpoint]} onValueChange={([next]) => { if (next) choose(next as Asked['endpoint']) }}>
          {(['all', 'list'] as const).map((id) => <ToggleGroupItem key={id} value={id}>{ENDPOINTS[id].name}</ToggleGroupItem>)}
        </ToggleGroup>
        <code className="address">
          <span className="verb">GET</span> {`${apiAddress}${about.path}`.split(/(?<=\/)/).map((part, index) => <span key={index}>{part}<wbr /></span>)}
        </code>
      </div>

      <div className="field">
        <label htmlFor="try-key">API key ({about.key})</label>
        <div className="keyrow">
          <Input
            id="try-key"
            ref={keyInput}
            type={show ? 'text' : 'password'}
            // Browsers ignore “off” on a password field and may fill in the visitor’s sign-in password.
            autoComplete={show ? 'off' : 'new-password'}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            translate="no"
            placeholder="Paste your key (pdk_live_…)"
            disabled={blocked}
            aria-invalid={rejected || Boolean(keyMistake) || undefined}
            aria-describedby={keyMistake ? 'try-key-mistake try-key-help' : 'try-key-help'}
            // Keeps the key out of session replays and password managers.
            data-sentry-mask="true"
            data-1p-ignore
            data-lpignore="true"
            onChange={(event) => onKeyChange(event.target.value)}
            onKeyDown={onEnter}
          />
          <Button type="button" variant="outline" disabled={!key} onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</Button>
          <Button type="button" variant="outline" disabled={!key} onClick={clear}>Clear</Button>
        </div>
        {keyMistake && <p className="mistake" id="try-key-mistake">{keyMistake}</p>}
        <p className="help" id="try-key-help">Kept only on this page and never saved. Leave the page and it is gone.</p>
      </div>

      <div className="filters">
        {endpoint === 'all'
          ? <Check label={<>Only policies in effect (<code>enabled=true</code>)</>} checked={enabledOnly} onChange={setEnabledOnly} />
          : <>
              <Field id="try-workspace" label="Workspace ID" wide mistake={workspaceMistake}>
                <Input id="try-workspace" aria-invalid={Boolean(workspaceMistake) || undefined} aria-describedby={workspaceMistake ? 'try-workspace-mistake' : undefined} autoComplete="off" spellCheck={false} placeholder="00000000-0000-0000-0000-000000000000" value={workspace} onChange={(event) => setWorkspace(event.target.value)} onKeyDown={onEnter} />
              </Field>
              <Field id="try-status" label="Status">
                <Select value={status} onValueChange={(value) => setStatus(String(value))}>
                  <SelectTrigger id="try-status" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="active">active</SelectItem>
                    <SelectItem value="inactive">inactive</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
            </>}
        <Field id="try-on" label="On date (optional)">
          <Input id="try-on" autoComplete="off" placeholder="YYYY-MM-DD" value={on} onChange={(event) => setOn(event.target.value)} onKeyDown={onEnter} />
        </Field>
        {endpoint === 'list' && <>
          <Field id="try-limit" label="Limit" narrow>
            <Input id="try-limit" autoComplete="off" inputMode="numeric" value={limit} onChange={(event) => setLimit(event.target.value)} onKeyDown={onEnter} />
          </Field>
          <Field id="try-offset" label="Offset" narrow>
            <Input id="try-offset" autoComplete="off" inputMode="numeric" value={offset} onChange={(event) => setOffset(event.target.value)} onKeyDown={onEnter} />
          </Field>
        </>}
        {endpoint === 'all' && etag && <Check label="Only if changed (send the last ETag)" checked={onlyIfChanged} onChange={setOnlyIfChanged} />}
      </div>
      {keyElsewhere && <p className="mistake">That looks like a key. Paste it in the API key field only.</p>}

      <div className="sendrow">
        {/* Stays focusable while it works, so focus is not lost and Tab goes on into the reply. */}
        <Button ref={sendButton} type="button" className="send" disabled={!canSend} focusableWhenDisabled={sending || secondsLeft > 0} onClick={() => call()}>
          {sending ? 'Sending…' : secondsLeft > 0
            ? <><span aria-hidden="true">Send in {secondsLeft} s</span><span className="sr-only">Send</span></>
            : 'Send'}
        </Button>
        <span className="help">A real call. It counts toward this key’s limit of {about.limit} a minute, unless your server sets another limit.</span>
      </div>
    </div>

    <section ref={replyArea} className="reply" aria-label="Reply" tabIndex={-1}>
      <TryReplyArea
        reply={reply}
        blocked={blocked}
        curl={`curl -sS -H "Authorization: Bearer $POLICYDESK_API_KEY" "${address()}"`}
        secondsLeft={secondsLeft}
        onCancel={() => { focusForm(); reset() }}
        onRetry={() => { focusForm(); call() }}
        onSendWithoutEtag={() => { focusForm(); setOnlyIfChanged(false); call(false) }}
        // The other address needs another key, so Send is not ready: the reply keeps the focus.
        onSwitch={(next) => { replyArea.current?.focus(); choose(next) }}
      />
    </section>
  </div>
}

/** Seconds until a 429 is over; 0 when there is none. */
function useSecondsLeft(wait: { retryAfter: number; retryAt: number } | null) {
  const [now, setNow] = useState(() => Date.now())
  const retryAt = wait?.retryAt

  useEffect(() => {
    if (!retryAt) return
    const timer = window.setInterval(() => {
      setNow(Date.now())
      if (Date.now() >= retryAt) window.clearInterval(timer)
    }, 500)
    return () => window.clearInterval(timer)
  }, [retryAt])

  // `now` can be older than the answer at first, hence the upper bound.
  return wait ? Math.min(wait.retryAfter, Math.max(0, Math.ceil((wait.retryAt - now) / 1000))) : 0
}

function Field({ id, label, wide, narrow, mistake, children }: { id: string; label: string; wide?: boolean; narrow?: boolean; mistake?: string | null; children: ReactNode }) {
  return <div className="field" data-size={wide ? 'wide' : narrow ? 'narrow' : undefined}>
    <label htmlFor={id}>{label}</label>
    {children}
    {mistake && <p className="mistake" id={`${id}-mistake`}>{mistake}</p>}
  </div>
}

function Check({ label, checked, onChange }: { label: ReactNode; checked: boolean; onChange: (checked: boolean) => void }) {
  return <label className="check">
    <Switch checked={checked} onCheckedChange={onChange} />
    <span>{label}</span>
  </label>
}
